import { API_URL } from "../../../constants.ts";

export interface CommunityInvitePreview {
  code: string;
  name: string;
  description?: string | null;
  coverImageUrl?: string | null;
  tags: string[];
  requirePhone: boolean;
  askRelationshipStatus: boolean;
  ownerName?: string | null;
  ownerPhoto?: string | null;
}

export type InviteLookupResult =
  | { status: "ok"; community: CommunityInvitePreview }
  | { status: "not_found" }
  | { status: "error"; message: string };

export async function fetchCommunityInvite(
  code: string,
  signal?: AbortSignal,
): Promise<InviteLookupResult> {
  const normalized = code.trim().toLowerCase();
  if (!normalized) return { status: "not_found" };
  try {
    const res = await fetch(
      `${API_URL}/api/communities/invite?code=${encodeURIComponent(normalized)}`,
      { signal },
    );
    if (res.status === 404) return { status: "not_found" };
    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      return {
        status: "error",
        message: errData?.error ?? "Failed to verify community code",
      };
    }
    const data = await res.json();
    if (!data?.community) return { status: "not_found" };
    return { status: "ok", community: data.community };
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") {
      return { status: "error", message: "aborted" };
    }
    return {
      status: "error",
      message: e instanceof Error ? e.message : "Failed to verify community code",
    };
  }
}
