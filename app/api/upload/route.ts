import { NextRequest, NextResponse } from "next/server";
import { revalidateEventPage } from "@/lib/event-page-cache";
import { getAuthFromRequest } from "@/lib/auth";
import { userCanAdminCampaign } from "@/lib/campaign-access";
import { createServiceRoleClient } from "@/lib/supabase-admin";
import { extensionForImageMime, sniffImageMime } from "@/lib/image-magic";
import type { Campaign } from "@/lib/types";
import { isCoverImageEnabledForOrgOrFlag } from "@/lib/org-feature-gates";
import { EVENT_MEDIA_BUCKET, eventMediaPath, removeCoverIfUnreferenced } from "@/lib/event-media";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const BUCKET = EVENT_MEDIA_BUCKET;

export async function POST(request: NextRequest) {
  // Set after a cover lands in storage; cleared once campaigns.cover_image_url is
  // saved. On persist failure (returned error or throw) we roll this URL back via
  // removeCoverIfUnreferenced — never the previous cover still on the row.
  let uploadedCoverUrlToRollback: string | null = null;
  let adminForRollback: ReturnType<typeof createServiceRoleClient> | null = null;

  try {
    // 1. Verify JWT
    const auth = await getAuthFromRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.message }, { status: auth.status });
    }
    const { supabase, user } = auth;

    // 2. Parse multipart form
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Invalid form data" }, { status: 400 });
    }

    const file = form.get("file") as File | null;
    const uploadType = form.get("type") as string | null;
    const eventId = form.get("eventId") as string | null;
    const brandId = (form.get("brand") as string | null) ?? "wardsignup";

    // 3. Validate inputs
    if (!file) {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: "Only JPEG, PNG, or WebP images are accepted" },
        { status: 400 }
      );
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json(
        { error: "File must be under 5 MB" },
        { status: 400 }
      );
    }
    if (!uploadType || !["logo", "cover"].includes(uploadType)) {
      return NextResponse.json(
        { error: "type must be 'logo' or 'cover'" },
        { status: 400 }
      );
    }
    if (uploadType === "cover" && !eventId) {
      return NextResponse.json(
        { error: "eventId is required for cover uploads" },
        { status: 400 }
      );
    }

    const admin = createServiceRoleClient();
    adminForRollback = admin;
    let previousCoverUrl: string | null = null;

    // 4. Ownership check for cover uploads
    if (uploadType === "cover" && eventId) {
      const { data: event, error: evErr } = await admin
        .from("campaigns")
        .select("organization_id, cover_image_url")
        .eq("id", eventId)
        .single();
      if (evErr || !event) {
        return NextResponse.json({ error: "Event not found" }, { status: 404 });
      }
      previousCoverUrl = (event as { cover_image_url: string | null }).cover_image_url;
      if (!(await userCanAdminCampaign(supabase, user, event as Pick<Campaign, "organization_id">))) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
      if (!(await isCoverImageEnabledForOrgOrFlag((event as { organization_id: string | null }).organization_id))) {
        return NextResponse.json({ error: "Cover images aren't available yet" }, { status: 403 });
      }
    }

    // 5. Build storage path. Check the file bytes match the declared type
    // before anything is stored (the browser supplied type is not trusted).
    const bytes = await file.arrayBuffer();
    const sniffed = sniffImageMime(new Uint8Array(bytes));
    if (!sniffed || sniffed !== file.type) {
      return NextResponse.json(
        { error: "File contents do not match the declared image type" },
        { status: 400 }
      );
    }
    const ext = extensionForImageMime(sniffed);
    const storagePath =
      uploadType === "logo"
        ? `${user.id}/logo.${ext}`
        : `${user.id}/events/${eventId}/cover.${ext}`;

    // 6. Upload to Supabase Storage (service role for consistency with codebase patterns)
    const { error: uploadErr } = await admin.storage
      .from(BUCKET)
      .upload(storagePath, bytes, {
        contentType: file.type,
        upsert: true,
        // Seconds only; supabase-js builds the header. URLs carry ?v= so a year is safe.
        cacheControl: "31536000",
      });
    if (uploadErr) {
      console.error("Storage upload error:", uploadErr);
      return NextResponse.json({ error: "Upload failed" }, { status: 500 });
    }

    // 7. Get public URL (append cache-buster so replaced images show immediately)
    const { data: { publicUrl } } = admin.storage
      .from(BUCKET)
      .getPublicUrl(storagePath);
    const urlWithVersion = `${publicUrl}?v=${Date.now()}`;
    if (uploadType === "cover") {
      uploadedCoverUrlToRollback = urlWithVersion;
    }

    // 8. Persist URL to DB
    if (uploadType === "logo") {
      // organizer_profiles has a composite PK (user_id, brand_id).
      // Upsert so it works even if the row doesn't exist yet (new users who haven't
      // triggered the welcome email yet won't have a row yet).
      const { error: updateErr } = await admin
        .from("organizer_profiles")
        .upsert({
          user_id: user.id,
          brand_id: brandId,
          logo_url: urlWithVersion,
          email_lower: user.email?.toLowerCase() ?? null,
        } as never, { onConflict: "user_id,brand_id" });
      if (updateErr) {
        console.error("organizer_profiles upsert error:", updateErr);
        return NextResponse.json(
          { error: "Failed to save logo URL" },
          { status: 500 }
        );
      }
    } else {
      // Update campaigns.cover_image_url. Require exactly one affected row
      // (.select().single()): a deleted/missing event yields zero rows with no
      // PostgREST error on a bare update, which would otherwise look like success
      // and orphan the upload. On any persist failure, roll back only the newly
      // uploaded object when unreferenced — never a previous cover still on the row.
      let patchErr: { message?: string } | null = null;
      let patchedId: string | null = null;
      try {
        const result = await admin
          .from("campaigns")
          .update({ cover_image_url: urlWithVersion, cover_position: null } as never)
          .eq("id", eventId!)
          .select("id")
          .single();
        patchErr = result.error;
        patchedId = (result.data as { id?: string } | null)?.id ?? null;
      } catch (persistErr) {
        console.error("campaigns cover_image_url update threw:", persistErr);
        await removeCoverIfUnreferenced(admin, uploadedCoverUrlToRollback);
        uploadedCoverUrlToRollback = null;
        return NextResponse.json(
          { error: "Failed to save cover image URL" },
          { status: 500 }
        );
      }
      if (patchErr || !patchedId) {
        console.error(
          "campaigns cover_image_url update error:",
          patchErr ?? "no campaign row updated"
        );
        // Marker still set until cleanup runs; then clear so outer catch does not double-roll.
        await removeCoverIfUnreferenced(admin, uploadedCoverUrlToRollback);
        uploadedCoverUrlToRollback = null;
        return NextResponse.json(
          { error: "Failed to save cover image URL" },
          { status: 500 }
        );
      }
      // Persist confirmed (one campaign row returned) — do not roll back the new
      // cover if later old-object cleanup throws.
      uploadedCoverUrlToRollback = null;
      // The public event page caches the cover row: show the new cover next load.
      revalidateEventPage(eventId);
      // Clean up the old object if it lived at a different path (other
      // format, other uploader, or a file shared from a duplicated event).
      if (eventMediaPath(previousCoverUrl) !== storagePath) {
        await removeCoverIfUnreferenced(admin, previousCoverUrl);
      }
    }

    return NextResponse.json({ url: urlWithVersion });
  } catch (e) {
    console.error("upload route:", e);
    if (uploadedCoverUrlToRollback) {
      try {
        const admin = adminForRollback ?? createServiceRoleClient();
        await removeCoverIfUnreferenced(admin, uploadedCoverUrlToRollback);
      } catch (cleanupErr) {
        console.error("upload route cover rollback:", cleanupErr);
      }
    }
    return NextResponse.json(
      { error: "Something went wrong. Please try again." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await getAuthFromRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.message }, { status: auth.status });
    }
    const { supabase, user } = auth;

    const { type, eventId, brand } = await request.json() as {
      type: "logo" | "cover";
      eventId?: string;
      brand?: string;
    };

    if (!type || !["logo", "cover"].includes(type)) {
      return NextResponse.json({ error: "type must be 'logo' or 'cover'" }, { status: 400 });
    }
    if (type === "cover" && !eventId) {
      return NextResponse.json({ error: "eventId is required" }, { status: 400 });
    }

    const admin = createServiceRoleClient();
    let previousCoverUrl: string | null = null;

    // Ownership check for cover
    if (type === "cover" && eventId) {
      const { data: event, error: evErr } = await admin
        .from("campaigns")
        .select("organization_id, cover_image_url")
        .eq("id", eventId)
        .single();
      if (evErr || !event) {
        return NextResponse.json({ error: "Event not found" }, { status: 404 });
      }
      previousCoverUrl = (event as { cover_image_url: string | null }).cover_image_url;
      if (!(await userCanAdminCampaign(supabase, user, event as Pick<Campaign, "organization_id">))) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    if (type === "logo") {
      const brandId = brand ?? "wardsignup";
      // Clear DB column
      await admin
        .from("organizer_profiles")
        .update({ logo_url: null } as never)
        .eq("user_id", user.id)
        .eq("brand_id", brandId);
      // Best-effort: remove all possible extensions from storage
      for (const ext of ["jpg", "png", "webp"]) {
        await admin.storage.from(BUCKET).remove([`${user.id}/logo.${ext}`]);
      }
    } else {
      // Clear DB column
      await admin
        .from("campaigns")
        .update({ cover_image_url: null, cover_position: null } as never)
        .eq("id", eventId!);
      revalidateEventPage(eventId);
      // Remove the actual stored object (may belong to another admin's folder
      // or be shared with a duplicated event — the helper checks references).
      await removeCoverIfUnreferenced(admin, previousCoverUrl);
    }

    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("upload DELETE route:", e);
    return NextResponse.json({ error: "Something went wrong." }, { status: 500 });
  }
}
