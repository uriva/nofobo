// deno-lint-ignore-file no-explicit-any
// NOFOBO Backend - Deno Server
// Handles profile creation, community-scoped pair selection, and ELO ranking

export function updateElo(
  winnerElo: number,
  loserElo: number,
): { winner: number; loser: number } {
  const K = 32;
  const expectedWinner = 1 / (1 + Math.pow(10, (loserElo - winnerElo) / 400));
  const expectedLoser = 1 / (1 + Math.pow(10, (winnerElo - loserElo) / 400));

  return {
    winner: Math.round(winnerElo + K * (1 - expectedWinner)),
    loser: Math.round(loserElo + K * (0 - expectedLoser)),
  };
}

const GENDER_TO_ATTRACTION: Record<string, string> = {
  man: "men",
  woman: "women",
  nonbinary: "nonbinary",
};

export function parseAttractedTo(raw: any): string[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.startsWith("[")) {
    try {
      return JSON.parse(raw);
    } catch { /* fall through */ }
  }
  if (raw === "both") return ["men", "women"];
  return [raw];
}

export function isAttractionCompatible(
  myGender: string,
  myAttractedTo: any,
  theirGender: string,
  theirAttractedTo: any,
): boolean {
  const myList = parseAttractedTo(myAttractedTo);
  const theirList = parseAttractedTo(theirAttractedTo);

  const iLikeThem = myList.includes(
    GENDER_TO_ATTRACTION[theirGender] ?? theirGender,
  );
  const theyLikeMe = theirList.includes(
    GENDER_TO_ATTRACTION[myGender] ?? myGender,
  );

  return iLikeThem && theyLikeMe;
}

import { id } from "@instantdb/admin";
import adminDb from "./db.ts";
import {
  runMatching,
  selectNextPair,
  type UserEloData,
} from "./galeShapley.ts";
import { ELO_DEFAULT } from "../../constants.ts";

// Admin email whitelist
const ADMIN_EMAILS = [
  "uri.valevski@gmail.com",
  "BurningMan@alumni.stanford.edu",
];

// --- CORS ---
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function json(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      ...(extraHeaders ?? {}),
    },
  });
}

function extractStoragePath(urlOrPath: string): string {
  if (!urlOrPath) return "";
  if (!urlOrPath.startsWith("http")) return urlOrPath;
  try {
    const decoded = decodeURIComponent(urlOrPath);
    const match = decoded.match(/((?:profiles|communities)\/[^?]+)/);
    if (match) return match[1];
  } catch {
    // ignore malformed URI encoding
  }
  return urlOrPath;
}

async function resolveStorageUrl(
  dbClient: any,
  pathOrUrl: string | undefined | null,
): Promise<string | null> {
  if (!pathOrUrl) return null;
  const storagePath = extractStoragePath(pathOrUrl);
  if (
    !storagePath.startsWith("profiles/") &&
    !storagePath.startsWith("communities/")
  ) {
    return pathOrUrl;
  }
  try {
    const res = await dbClient.query({
      $files: { $: { where: { path: storagePath } } },
    });
    const url = res?.$files?.[0]?.url;
    if (url && typeof url === "string") return url;
  } catch {
    // fall through to getDownloadUrl
  }
  try {
    const dl = await dbClient.storage?.getDownloadUrl?.(storagePath);
    const url = typeof dl === "string" ? dl : dl?.url;
    if (url && typeof url === "string") return url;
  } catch {
    // ignore
  }
  return null;
}

const VALID_GENDERS = new Set(["man", "woman", "nonbinary"]);
const MAX_COMMUNITY_CODE_LENGTH = 128;
const MAX_PROFILE_PHOTOS = 6;

// --- Auth helper ---
async function verifyAdmin(
  dbClient: any,
  email: string,
  communityCode: string,
): Promise<boolean> {
  const normalizedEmail = email.toLowerCase();
  if (ADMIN_EMAILS.some((e) => e.toLowerCase() === normalizedEmail)) {
    return true;
  }
  if (!communityCode) return false;

  const { communities } = await dbClient.query({
    communities: { $: { where: { code: communityCode } } },
  });

  if (communities.length === 0) return false;

  const community = communities[0];
  const adminEmails: string[] = Array.isArray(community.adminEmails)
    ? community.adminEmails
    : [];
  return adminEmails.some((e: string) => e.toLowerCase() === normalizedEmail);
}

async function verifyAuth(
  dbClient: any,
  req: Request,
): Promise<{ id: string; email: string } | null> {
  const token = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!token) return null;
  try {
    const user = await dbClient.auth.verifyToken(token);
    if (!user) return null;
    return { id: user.id, email: user.email ?? "" };
  } catch {
    return null;
  }
}

export function createHandler(deps?: { db?: any }) {
  const dbClient = deps?.db ?? adminDb;

  return async function handleRequest(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/api/version" && req.method === "GET") {
      return json({
        commit: Deno.env.get("RENDER_GIT_COMMIT") ||
          Deno.env.get("VITE_COMMIT_HASH") || "unknown",
      });
    }

    // Health check
    if (path === "/api/health") {
      return json({ status: "ok", app: "NOFOBO" });
    }

    // --- Scoped Community Invite Lookup (exact code match only, non-enumerable) ---
    if (path === "/api/communities/invite" && req.method === "GET") {
      const rawCode = url.searchParams.get("code")?.trim().toLowerCase() ?? "";
      if (!rawCode || rawCode.length > MAX_COMMUNITY_CODE_LENGTH) {
        return json({ error: "Community code required" }, 400, {
          "Cache-Control": "no-store",
        });
      }

      try {
        const { communities } = await dbClient.query({
          communities: {
            $: { where: { code: rawCode } },
            creator: {
              profile: {
                community: {},
              },
            },
          },
        });

        const community = communities?.[0];
        if (!community) {
          return json({ error: "Community not found" }, 404, {
            "Cache-Control": "no-store",
          });
        }

        const creatorObj = Array.isArray(community.creator)
          ? community.creator[0]
          : community.creator;
        const creatorProfiles = Array.isArray(creatorObj?.profile)
          ? creatorObj.profile
          : creatorObj?.profile
          ? [creatorObj.profile]
          : [];
        const creatorProfile = creatorProfiles.find((p: any) => {
          const c = Array.isArray(p?.community) ? p.community[0] : p?.community;
          return c?.id === community.id || c?.code === community.code;
        }) ?? creatorProfiles[0];

        const ownerName: string | null = creatorProfile?.name ?? null;
        const rawOwnerPhoto: string | null = creatorProfile?.photoUrl ??
          (Array.isArray(creatorProfile?.photoUrls)
            ? creatorProfile.photoUrls[0]
            : null) ??
          null;

        const [coverImageUrl, ownerPhoto] = await Promise.all([
          resolveStorageUrl(dbClient, community.coverImageUrl),
          resolveStorageUrl(dbClient, rawOwnerPhoto),
        ]);

        return json(
          {
            community: {
              code: community.code,
              name: community.name,
              description: community.description ?? null,
              coverImageUrl,
              tags: Array.isArray(community.tags) ? community.tags : [],
              requirePhone: !!community.requirePhone,
              askRelationshipStatus: !!community.askRelationshipStatus ||
                community.code === "burningdesire",
              ownerName,
              ownerPhoto,
            },
          },
          200,
          { "Cache-Control": "no-store" },
        );
      } catch (e) {
        console.error("Community invite lookup error:", e);
        return json({ error: "Failed to look up community" }, 500, {
          "Cache-Control": "no-store",
        });
      }
    }

    // --- Join Community (validated exact invite code, authenticated) ---
    if (path === "/api/communities/join" && req.method === "POST") {
      const user = await verifyAuth(dbClient, req);
      if (!user) {
        return json({ error: "Unauthorized" }, 401, {
          "Cache-Control": "no-store",
        });
      }

      let body: Record<string, unknown>;
      try {
        body = await req.json();
      } catch {
        return json({ error: "Invalid JSON body" }, 400, {
          "Cache-Control": "no-store",
        });
      }

      const code = typeof body.code === "string"
        ? body.code.trim().toLowerCase()
        : "";
      if (!code || code.length > MAX_COMMUNITY_CODE_LENGTH) {
        return json({ error: "Community code required" }, 400, {
          "Cache-Control": "no-store",
        });
      }

      try {
        const { communities } = await dbClient.query({
          communities: { $: { where: { code } } },
        });
        const targetCommunity = communities?.[0];
        if (!targetCommunity) {
          return json({ error: "Community not found" }, 404, {
            "Cache-Control": "no-store",
          });
        }

        const name = typeof body.name === "string" ? body.name.trim() : "";
        const age = typeof body.age === "number"
          ? body.age
          : parseInt(String(body.age ?? ""), 10);
        const gender = typeof body.gender === "string"
          ? body.gender.trim()
          : "";
        const attractedTo = Array.isArray(body.attractedTo)
          ? body.attractedTo.filter(
            (v): v is string => typeof v === "string" && v.trim().length > 0,
          )
          : [];
        const bio = typeof body.bio === "string" ? body.bio.trim() : "";
        const location = typeof body.location === "string"
          ? body.location.trim() || undefined
          : undefined;
        const phone = typeof body.phone === "string"
          ? body.phone.trim() || undefined
          : undefined;
        const askRelationshipStatus = !!targetCommunity.askRelationshipStatus ||
          targetCommunity.code === "burningdesire";
        const relationshipStatus = askRelationshipStatus &&
            typeof body.relationshipStatus === "string"
          ? body.relationshipStatus.trim() || undefined
          : undefined;
        const tags = Array.isArray(body.tags)
          ? body.tags.filter((t): t is string => typeof t === "string")
          : [];
        const rawPhotoUrls = Array.isArray(body.photoUrls)
          ? body.photoUrls
            .filter(
              (u): u is string => typeof u === "string" && u.trim().length > 0,
            )
            .slice(0, MAX_PROFILE_PHOTOS)
          : [];

        const missing: string[] = [];
        if (!name) missing.push("name");
        if (isNaN(age) || age < 18 || age > 120) missing.push("age (18+)");
        if (targetCommunity.requirePhone && !phone) {
          missing.push("phone number");
        }
        if (!gender || !VALID_GENDERS.has(gender)) missing.push("gender");
        if (attractedTo.length === 0) missing.push("attractedTo");
        if (askRelationshipStatus && !relationshipStatus) {
          missing.push("relationshipStatus");
        }
        if (rawPhotoUrls.length === 0) missing.push("at least 1 photo");
        if (!bio) missing.push("bio");

        if (missing.length > 0) {
          return json(
            { error: `Invalid or missing fields: ${missing.join(", ")}` },
            400,
            { "Cache-Control": "no-store" },
          );
        }

        const { profiles: allProfiles = [] } = await dbClient.query({
          profiles: {
            $: { where: { "user.id": user.id } },
            community: {},
          },
        });

        // Allow only photos uploaded under this user's own storage prefix or already on one of their own profiles
        const existingOwnPhotos = new Set<string>();
        for (const p of allProfiles) {
          if (typeof p.photoUrl === "string" && p.photoUrl) {
            existingOwnPhotos.add(p.photoUrl);
            existingOwnPhotos.add(extractStoragePath(p.photoUrl));
          }
          if (Array.isArray(p.photoUrls)) {
            for (const u of p.photoUrls) {
              if (typeof u === "string" && u) {
                existingOwnPhotos.add(u);
                existingOwnPhotos.add(extractStoragePath(u));
              }
            }
          }
        }

        const ownedPrefix = `profiles/${user.id}/`;
        const finalPhotoUrls: string[] = [];
        for (const raw of rawPhotoUrls) {
          const trimmed = raw.trim();
          const normalized = extractStoragePath(trimmed);
          const isOwnedPath = normalized.startsWith(ownedPrefix) &&
            !normalized.includes("..");
          const isExistingOwn = existingOwnPhotos.has(normalized) ||
            existingOwnPhotos.has(trimmed);
          if (!isOwnedPath && !isExistingOwn) {
            return json({ error: "Invalid photo path" }, 400, {
              "Cache-Control": "no-store",
            });
          }
          finalPhotoUrls.push(normalized);
        }

        const existingForCommunity = allProfiles.find((p: any) => {
          const comm = Array.isArray(p.community)
            ? p.community[0]
            : p.community;
          return comm?.code === code || comm?.id === targetCommunity.id;
        });
        const unlinkedProfile = allProfiles.find((p: any) => {
          const comm = Array.isArray(p.community)
            ? p.community[0]
            : p.community;
          return !comm;
        });
        const profileId = existingForCommunity?.id || unlinkedProfile?.id ||
          id();

        const profileData: Record<string, unknown> = {
          name,
          age,
          gender,
          attractedTo,
          relationshipStatus: askRelationshipStatus
            ? relationshipStatus
            : undefined,
          tags,
          bio,
          location,
          phone,
          onboardingComplete: true,
          createdAt: existingForCommunity?.createdAt ?? Date.now(),
          photoUrl: finalPhotoUrls[0],
          photoUrls: finalPhotoUrls,
        };

        try {
          await dbClient.transact([
            dbClient.tx.profiles[profileId]
              .update(profileData)
              .link({ user: user.id, community: targetCommunity.id }),
          ]);
        } catch (txErr) {
          const fallbackId = allProfiles[0]?.id;
          if (fallbackId && fallbackId !== profileId) {
            await dbClient.transact([
              dbClient.tx.profiles[fallbackId]
                .update(profileData)
                .link({ user: user.id, community: targetCommunity.id }),
            ]);
          } else {
            throw txErr;
          }
        }

        return json(
          {
            success: true,
            profileId,
            communityCode: targetCommunity.code,
          },
          200,
          { "Cache-Control": "no-store" },
        );
      } catch (e) {
        console.error("Join community error:", e);
        return json({ error: "Failed to join community" }, 500, {
          "Cache-Control": "no-store",
        });
      }
    }

    // --- Get Next Comparison Pair ---
    if (path === "/api/compare/pair" && req.method === "GET") {
      const user = await verifyAuth(dbClient, req);
      if (!user) return json({ error: "Unauthorized" }, 401);

      try {
        // Get user's profile(s) with community link
        const { profiles: myProfiles } = await dbClient.query({
          profiles: { $: { where: { "user.id": user.id } }, community: {} },
        });
        const requestedCommunity = url.searchParams.get("community");
        let myProfile = myProfiles[0];
        if (requestedCommunity) {
          myProfile = myProfiles.find((p: any) => {
            const c = Array.isArray(p.community) ? p.community[0] : p.community;
            return c?.code === requestedCommunity;
          });
        }

        if (!myProfile) return json({ error: "Profile not found" }, 404);

        const myCommunityObj = Array.isArray(myProfile.community)
          ? myProfile.community[0]
          : myProfile.community;
        const myCommunity = myCommunityObj?.code;
        if (!myCommunity) {
          return json({ error: "Profile not linked to a community" }, 400);
        }
        const myGender = myProfile.gender;
        const myAttractedTo = myProfile.attractedTo ?? "both";
        const myMatchStatuses: string[] = myProfile.matchWithStatuses || [];

        // Get optional filters from query params
        const minAge = url.searchParams.get("minAge");
        const maxAge = url.searchParams.get("maxAge");
        const filterTags = url.searchParams.get("tags"); // comma-separated
        const filterStatuses = url.searchParams.get("statuses"); // comma-separated

        // Get all profiles in same community
        const { profiles: candidates } = await dbClient.query({
          profiles: {
            $: {
              where: {
                "community.code": myCommunity,
                onboardingComplete: true,
              },
            },
            user: {},
          },
        });

        // Filter: not self, attraction compatible, relationship status match, age, tags
        const eligible = candidates.filter((p: any) => {
          if (p.user?.[0]?.id === user.id) return false;

          // Attraction compatibility (mutual)
          if (
            !isAttractionCompatible(
              myGender,
              myAttractedTo,
              p.gender,
              p.attractedTo ?? "both",
            )
          ) {
            return false;
          }

          // Relationship status filter: their status must be in my "match with" list
          if (myMatchStatuses.length > 0 && p.relationshipStatus) {
            if (!myMatchStatuses.includes(p.relationshipStatus)) return false;
          }

          // Age filter
          if (minAge && p.age < parseInt(minAge)) return false;
          if (maxAge && p.age > parseInt(maxAge)) return false;

          // Kink tag filter (if specified, at least one overlap required)
          if (filterTags) {
            const required = filterTags.split(",").map((t) => t.trim());
            const theirTags: string[] = p.tags || [];
            if (!required.some((r: any) => theirTags.includes(r))) return false;
          }

          // Relationship status filter (from query params)
          if (filterStatuses) {
            const allowed = filterStatuses.split(",").map((s) => s.trim());
            if (
              p.relationshipStatus && !allowed.includes(p.relationshipStatus)
            ) {
              return false;
            }
          }

          return true;
        });

        // Get user's existing comparisons in this community
        const { comparisons } = await dbClient.query({
          comparisons: {
            $: {
              where: {
                "voterProfile.user.id": user.id,
                "voterProfile.community.code": myCommunity,
              },
            },
            winnerProfile: { user: {} },
            loserProfile: { user: {} },
          },
        });

        // Build set of comparedPairs directly from all of the user's comparisons.
        // Candidates are already filtered by community + eligibility, so pairs
        // involving non-eligible users will simply never be selected below.
        if (eligible.length < 2) {
          return json({
            pair: null,
            reason: "Not enough compatible profiles yet. Check back later!",
            eligibleCount: eligible.length,
            totalComparisons: comparisons.length,
          });
        }

        const comparedPairs = new Set<string>();
        for (const c of comparisons) {
          const winnerProfile = Array.isArray(c.winnerProfile)
            ? c.winnerProfile[0]
            : c.winnerProfile;
          const loserProfile = Array.isArray(c.loserProfile)
            ? c.loserProfile[0]
            : c.loserProfile;

          const wId = Array.isArray(winnerProfile?.user)
            ? winnerProfile.user[0]?.id
            : winnerProfile?.user?.id;
          const lId = Array.isArray(loserProfile?.user)
            ? loserProfile.user[0]?.id
            : loserProfile?.user?.id;

          if (wId && lId) comparedPairs.add(`${wId}:${lId}`);
        }

        // Get user's ELO ratings
        const { eloRatings } = await dbClient.query({
          eloRatings: {
            $: {
              where: {
                "raterProfile.user.id": user.id,
                "raterProfile.community.code": myCommunity,
              },
            },
            targetProfile: { user: {} },
          },
        });

        const userElo = new Map<string, number>();
        for (const r of eloRatings) {
          const targetProfile = Array.isArray(r.targetProfile)
            ? r.targetProfile[0]
            : r.targetProfile;
          const targetId = Array.isArray(targetProfile?.user)
            ? targetProfile.user[0]?.id
            : targetProfile?.user?.id;
          if (targetId) userElo.set(targetId, r.score);
        }

        // Select next pair using user IDs
        const candidateUserIds = eligible
          .map((p: any) => Array.isArray(p.user) ? p.user[0]?.id : p.user?.id)
          .filter(Boolean) as string[];

        const pair = selectNextPair(userElo, comparedPairs, candidateUserIds);
        if (!pair) {
          return json({
            pair: null,
            reason: "You've compared all available profiles!",
            eligibleCount: eligible.length,
            totalComparisons: comparisons.length,
          });
        }

        // Return full profile data for both candidates
        const pairProfiles = pair.map((userId) =>
          eligible.find((p: any) => {
            const uid = Array.isArray(p.user) ? p.user[0]?.id : p.user?.id;
            return uid === userId;
          })
        );

        return json({
          pair: pairProfiles.map((p: any) => {
            const uid = Array.isArray(p?.user) ? p?.user[0]?.id : p?.user?.id;
            return {
              userId: uid,
              profileId: p?.id,
              name: p?.name,
              age: p?.age,
              bio: p?.bio ?? p?.aiDescription ?? "",
              photoUrl: p?.photoUrl,
              photoUrls: p?.photoUrls || [],
              relationshipStatus: p?.relationshipStatus,
              tags: p?.tags || [],
              elo: Math.round(userElo.get(uid) ?? ELO_DEFAULT),
            };
          }),
          totalComparisons: comparisons.length,
          eligibleCount: eligible.length,
        });
      } catch (e) {
        console.error("Pair selection error:", e);
        return json({ error: "Failed to select pair" }, 500);
      }
    }

    // --- Submit Comparison ---
    if (path === "/api/compare/submit" && req.method === "POST") {
      const user = await verifyAuth(dbClient, req);
      if (!user) return json({ error: "Unauthorized" }, 401);

      const body = await req.json();
      const { winnerId, loserId, community } = body;

      if (!winnerId || !loserId || !community) {
        return json(
          { error: "winnerId, loserId, and community required" },
          400,
        );
      }

      try {
        // Find profiles for these users in this community
        const { profiles } = await dbClient.query({
          profiles: {
            $: { where: { "community.code": community } },
            user: {},
          },
        });

        const wProfile = profiles.find((p: any) => {
          const uid = Array.isArray(p.user) ? p.user[0]?.id : p.user?.id;
          return uid === winnerId;
        });
        const lProfile = profiles.find((p: any) => {
          const uid = Array.isArray(p.user) ? p.user[0]?.id : p.user?.id;
          return uid === loserId;
        });
        const vProfile = profiles.find((p: any) => {
          const uid = Array.isArray(p.user) ? p.user[0]?.id : p.user?.id;
          return uid === user.id;
        });

        if (!wProfile || !lProfile || !vProfile) {
          return json(
            { error: "Could not find profiles for one or more users" },
            400,
          );
        }

        // Create comparison record
        const comparisonId = id();
        await dbClient.transact([
          dbClient.tx.comparisons[comparisonId]
            .update({ createdAt: Date.now() })
            .link({
              voterProfile: vProfile.id,
              winnerProfile: wProfile.id,
              loserProfile: lProfile.id,
            }),
        ]);

        // Update ELO ratings
        const { eloRatings } = await dbClient.query({
          eloRatings: {
            $: { where: { "raterProfile.user.id": user.id } },
            targetProfile: { user: {} },
          },
        });

        let winnerElo = ELO_DEFAULT;
        let loserElo = ELO_DEFAULT;
        let winnerRatingId: string | null = null;
        let loserRatingId: string | null = null;

        for (const r of eloRatings) {
          const targetProfile = Array.isArray(r.targetProfile)
            ? r.targetProfile[0]
            : r.targetProfile;
          const targetId = Array.isArray(targetProfile?.user)
            ? targetProfile.user[0]?.id
            : targetProfile?.user?.id;
          if (targetId === winnerId) {
            winnerElo = r.score;
            winnerRatingId = r.id;
          }
          if (targetId === loserId) {
            loserElo = r.score;
            loserRatingId = r.id;
          }
        }

        const newElo = updateElo(winnerElo, loserElo);

        const txns = [];

        if (winnerRatingId) {
          txns.push(
            dbClient.tx.eloRatings[winnerRatingId].update({
              score: newElo.winner,
              comparisonsCount: (eloRatings.find((r: any) =>
                r.id === winnerRatingId
              )
                ?.comparisonsCount ?? 0) + 1,
            }),
          );
        } else {
          const newId = id();
          txns.push(
            dbClient.tx.eloRatings[newId]
              .update({ score: newElo.winner, comparisonsCount: 1 })
              .link({ raterProfile: vProfile.id, targetProfile: wProfile.id }),
          );
        }

        if (loserRatingId) {
          txns.push(
            dbClient.tx.eloRatings[loserRatingId].update({
              score: newElo.loser,
              comparisonsCount: (eloRatings.find((r: any) =>
                r.id === loserRatingId
              )
                ?.comparisonsCount ?? 0) + 1,
            }),
          );
        } else {
          const newId = id();
          txns.push(
            dbClient.tx.eloRatings[newId]
              .update({ score: newElo.loser, comparisonsCount: 1 })
              .link({ raterProfile: vProfile.id, targetProfile: lProfile.id }),
          );
        }

        await dbClient.transact(txns);

        return json({ success: true, newElo });
      } catch (e) {
        console.error("Comparison submit error:", e);
        return json({ error: "Failed to submit comparison" }, 500);
      }
    }

    // --- Flip a Comparison (swap winner/loser) ---
    if (path === "/api/compare/flip" && req.method === "POST") {
      const user = await verifyAuth(dbClient, req);
      if (!user) return json({ error: "Unauthorized" }, 401);

      const body = await req.json();
      const { comparisonId } = body;
      if (!comparisonId) {
        return json({ error: "comparisonId required" }, 400);
      }

      try {
        // Get the comparison and verify ownership
        const { comparisons } = await dbClient.query({
          comparisons: {
            $: { where: { id: comparisonId, "voterProfile.user.id": user.id } },
            winnerProfile: { user: {} },
            loserProfile: { user: {} },
          },
        });

        if (comparisons.length === 0) {
          return json({ error: "Comparison not found" }, 404);
        }

        const comp = comparisons[0];
        const oldWinnerProfileId = comp.winnerProfile?.[0]?.id;
        const oldLoserProfileId = comp.loserProfile?.[0]?.id;
        const oldWinnerUserId = comp.winnerProfile?.[0]?.user?.[0]?.id ||
          comp.winnerProfile?.[0]?.user?.id;
        const oldLoserUserId = comp.loserProfile?.[0]?.user?.[0]?.id ||
          comp.loserProfile?.[0]?.user?.id;

        if (!oldWinnerProfileId || !oldLoserProfileId) {
          return json({ error: "Invalid comparison data" }, 500);
        }

        // Swap the winner/loser links
        await dbClient.transact([
          dbClient.tx.comparisons[comparisonId]
            .unlink({
              winnerProfile: oldWinnerProfileId,
              loserProfile: oldLoserProfileId,
            })
            .link({
              winnerProfile: oldLoserProfileId,
              loserProfile: oldWinnerProfileId,
            }),
        ]);

        // Recalculate ELO: undo old result, apply new result
        // Get current ELO ratings for these two targets
        const { eloRatings } = await dbClient.query({
          eloRatings: {
            $: { where: { "raterProfile.user.id": user.id } },
            targetProfile: { user: {} },
          },
        });

        let oldWinnerElo = ELO_DEFAULT;
        let oldLoserElo = ELO_DEFAULT;
        let oldWinnerRatingId: string | null = null;
        let oldLoserRatingId: string | null = null;

        for (const r of eloRatings) {
          const targetProfile = Array.isArray(r.targetProfile)
            ? r.targetProfile[0]
            : r.targetProfile;
          const targetId = Array.isArray(targetProfile?.user)
            ? targetProfile.user[0]?.id
            : targetProfile?.user?.id;
          if (targetId === oldWinnerUserId) {
            oldWinnerElo = r.score;
            oldWinnerRatingId = r.id;
          }
          if (targetId === oldLoserUserId) {
            oldLoserElo = r.score;
            oldLoserRatingId = r.id;
          }
        }

        // Reverse the original ELO change, then apply new one
        // Step 1: Undo — old winner loses, old loser wins
        const undo = updateElo(oldLoserElo, oldWinnerElo);
        // Step 2: Apply flip — old loser is new winner, old winner is new loser
        const redo = updateElo(undo.winner, undo.loser);

        const txns = [];
        if (oldWinnerRatingId) {
          txns.push(
            dbClient.tx.eloRatings[oldWinnerRatingId].update({
              score: redo.loser,
            }),
          );
        }
        if (oldLoserRatingId) {
          txns.push(
            dbClient.tx.eloRatings[oldLoserRatingId].update({
              score: redo.winner,
            }),
          );
        }

        if (txns.length > 0) await dbClient.transact(txns);

        return json({ success: true });
      } catch (e) {
        console.error("Flip comparison error:", e);
        return json({ error: "Failed to flip comparison" }, 500);
      }
    }

    // --- Admin: Run Matching ---
    if (path === "/api/admin/match" && req.method === "POST") {
      const user = await verifyAuth(dbClient, req);
      if (!user) return json({ error: "Unauthorized" }, 401);

      const requestedCommunity = url.searchParams.get("community");
      if (!requestedCommunity) {
        return json({ error: "Community required" }, 400);
      }

      const isAdmin = await verifyAdmin(
        dbClient,
        user.email,
        requestedCommunity,
      );
      if (!isAdmin) {
        return json({ error: "Forbidden" }, 403);
      }

      try {
        // Get all completed profiles in community
        const { profiles } = await dbClient.query({
          profiles: {
            $: {
              where: {
                "community.code": requestedCommunity,
                onboardingComplete: true,
              },
            },
            user: {},
          },
        });

        // Get all ELO ratings for these users
        const userIds = profiles
          .map((p: any) => Array.isArray(p.user) ? p.user[0]?.id : p.user?.id)
          .filter(Boolean) as string[];

        const { eloRatings: allRatings } = await dbClient.query({
          eloRatings: {
            raterProfile: { user: {} },
            targetProfile: { user: {} },
          },
        });

        // Build UserEloData for each user
        const userIdSet = new Set(userIds);
        const users: UserEloData[] = profiles.map((p: any) => {
          const userId = Array.isArray(p.user)
            ? p.user[0]?.id
            : (p.user?.id ?? "");
          const ratings = new Map<string, number>();

          for (const r of allRatings) {
            const raterProfile = Array.isArray(r.raterProfile)
              ? r.raterProfile[0]
              : r.raterProfile;
            const targetProfile = Array.isArray(r.targetProfile)
              ? r.targetProfile[0]
              : r.targetProfile;
            const rId = Array.isArray(raterProfile?.user)
              ? raterProfile.user[0]?.id
              : raterProfile?.user?.id;
            const tId = Array.isArray(targetProfile?.user)
              ? targetProfile.user[0]?.id
              : targetProfile?.user?.id;

            if (rId === userId && userIdSet.has(tId ?? "")) {
              ratings.set(tId!, r.score);
            }
          }

          return {
            userId,
            gender: p.gender,
            attractedTo: p.attractedTo ?? "both",
            ratings,
          };
        });

        // Run Gale-Shapley matching
        const result = runMatching(users);

        // Build profile name lookup
        const nameByUserId = new Map<string, string>();
        for (const p of profiles) {
          const uid = Array.isArray(p.user) ? p.user[0]?.id : p.user?.id;
          if (uid) nameByUserId.set(uid, p.name);
        }

        // Format matches
        const matches = [...result.matches.entries()].map(
          ([proposer, receiver]) => ({
            user1: {
              userId: proposer,
              name: nameByUserId.get(proposer) ?? "Unknown",
            },
            user2: {
              userId: receiver,
              name: nameByUserId.get(receiver) ?? "Unknown",
            },
          }),
        );

        const unmatchedNames = result.unmatched.map(
          (uid) => nameByUserId.get(uid) ?? "Unknown",
        );

        return json({ matches, unmatchedNames });
      } catch (e) {
        console.error("Admin matching error:", e);
        return json({ error: "Failed to run matching" }, 500);
      }
    }

    return json({ error: "Not found" }, 404);
  };
}

export const handler = createHandler();

// --- Server ---
if (import.meta.main) {
  const port = parseInt(Deno.env.get("PORT") ?? "8000");
  console.log(`NOFOBO server running on port ${port}`);
  Deno.serve({ port }, handler);
}
