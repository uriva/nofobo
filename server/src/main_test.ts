// deno-lint-ignore-file no-explicit-any
import perms from "../../instant.perms.ts";
import { createHandler } from "./main.ts";

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEquals(actual: unknown, expected: unknown, msg = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    throw new Error(
      `Assertion failed${msg ? ` (${msg})` : ""}: expected ${b}, got ${a}`,
    );
  }
}

interface RecordedTx {
  entity: string;
  id: string;
  update?: Record<string, unknown>;
  link?: Record<string, unknown>;
}

function createMockDb(seed: {
  communities?: any[];
  profiles?: any[];
  files?: Array<{ path: string; url: string }>;
  tokens?: Record<string, { id: string; email: string }>;
}) {
  const transactions: RecordedTx[][] = [];

  const txProxy = new Proxy(
    {},
    {
      get(_target, entity: string) {
        return new Proxy(
          {},
          {
            get(_t2, recordId: string) {
              const entry: RecordedTx = { entity, id: recordId };
              const builder: any = {
                update(data: Record<string, unknown>) {
                  entry.update = data;
                  return builder;
                },
                link(links: Record<string, unknown>) {
                  entry.link = links;
                  return builder;
                },
                __entry: entry,
              };
              return builder;
            },
          },
        );
      },
    },
  );

  const db = {
    auth: {
      verifyToken(token: string) {
        const user = seed.tokens?.[token];
        if (!user) return Promise.resolve(null);
        return Promise.resolve(user);
      },
    },
    query(q: Record<string, any>) {
      const result: Record<string, any[]> = {};
      if (q.communities) {
        const code = q.communities.$?.where?.code;
        result.communities = (seed.communities ?? []).filter((c) =>
          code === undefined ? true : c.code === code
        );
      }
      if (q.profiles) {
        const uid = q.profiles.$?.where?.["user.id"];
        result.profiles = (seed.profiles ?? []).filter((p) => {
          if (uid === undefined) return true;
          const pUid = Array.isArray(p.user) ? p.user[0]?.id : p.user?.id;
          return pUid === uid;
        });
      }
      if (q.$files) {
        const path = q.$files.$?.where?.path;
        result.$files = (seed.files ?? []).filter((f) =>
          path === undefined ? true : f.path === path
        );
      }
      return Promise.resolve(result);
    },
    storage: {
      getDownloadUrl(path: string) {
        const file = (seed.files ?? []).find((f) => f.path === path);
        return Promise.resolve(file ? { url: file.url } : null);
      },
    },
    tx: txProxy,
    transact(ops: any[]) {
      transactions.push(ops.map((o) => o.__entry));
      return Promise.resolve({ status: "ok" });
    },
  };

  return { db, transactions };
}

Deno.test("instant.perms.ts denies unauthenticated profile/community/file/user enumeration and preserves prior hardening", () => {
  assertEquals(perms.$default.allow.$default, "false");
  assertEquals(perms.attrs.allow.$default, "false");
  assertEquals(perms.attrs.allow.create, "false");

  // Profiles must not be publicly viewable or client-creatable
  assert(
    perms.profiles.allow.view !== "true",
    "profiles.allow.view must not be true",
  );
  assert(
    perms.profiles.allow.view.includes("isOwner") &&
      perms.profiles.allow.view.includes("isCommunityMember"),
    "profiles.allow.view should scope to owner/community member/admin/match",
  );
  assertEquals(perms.profiles.allow.create, "false");
  assert(
    perms.profiles.allow.update.includes("isOwner") &&
      perms.profiles.allow.update.includes("onlyEditableProfileFields"),
    "profiles.allow.update should restrict to owner + safe fields",
  );
  assert(
    perms.profiles.fields.phone.includes("isCommunityAdmin"),
    "profiles.fields.phone must be preserved",
  );

  // Communities must not be publicly enumerable
  assert(
    perms.communities.allow.view !== "true",
    "communities.allow.view must not be true",
  );
  assert(
    perms.communities.allow.view.includes("isMember") &&
      perms.communities.allow.view.includes("isAdmin") &&
      perms.communities.allow.view.includes("isCreator"),
    "communities.allow.view must require membership/admin/creator",
  );
  assertEquals(perms.communities.allow.create, "isCreator");
  assert(
    perms.communities.fields.adminEmails.includes("isAdmin"),
    "communities.fields.adminEmails must be preserved",
  );

  // $users, $files, and matchCycles must require auth
  assertEquals(perms.$users.allow.view, "auth.id != null");
  assertEquals(perms.$users.allow.create, "data.email != null");
  assertEquals(
    perms.$users.fields.email,
    "auth.id != null && auth.id == data.id",
  );
  assertEquals(perms.matchCycles.allow.view, "auth.id != null");
  assert(
    perms.$files.allow.view.includes("auth.id != null") &&
      perms.$files.allow.view.includes("ruleParams.path"),
    "$files.allow.view must require auth and exact ruleParams.path",
  );
  assertEquals(perms.$files.allow.create, "auth.id != null");
  assertEquals(perms.matches.allow.update, "isParticipant && onlyRevealed");
});

Deno.test("GET /api/communities/invite requires exact code and returns only safe preview fields", async () => {
  const { db } = createMockDb({
    communities: [
      {
        id: "comm-secret-uuid",
        code: "secret-club",
        name: "Secret Club",
        description: "Welcome friends!",
        coverImageUrl: "communities/comm-secret-uuid/cover-1",
        tags: ["Burner", "Poly"],
        requirePhone: true,
        askRelationshipStatus: true,
        adminEmails: ["organizer@example.com"],
        creator: [
          {
            id: "creator-user-id",
            email: "organizer@example.com",
            profile: [
              {
                id: "creator-profile-id",
                name: "Maya",
                age: 31,
                bio: "Private dating bio that must NOT leak",
                phone: "15550001111",
                gender: "woman",
                tags: ["Dom"],
                photoUrl: "profiles/creator-user-id/photo-0",
                community: [{ id: "comm-secret-uuid", code: "secret-club" }],
              },
            ],
          },
        ],
      },
      {
        id: "comm-other-uuid",
        code: "other-private",
        name: "Other Private",
        adminEmails: ["other@example.com"],
      },
    ],
    files: [
      {
        path: "communities/comm-secret-uuid/cover-1",
        url: "https://storage.example/signed-cover",
      },
      {
        path: "profiles/creator-user-id/photo-0",
        url: "https://storage.example/signed-avatar",
      },
    ],
  });

  const handler = createHandler({ db });

  // Missing code -> 400
  const missingRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/invite"),
  );
  assertEquals(missingRes.status, 400);
  assertEquals(missingRes.headers.get("Cache-Control"), "no-store");

  // Unknown code -> 404 (cannot enumerate)
  const wrongRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/invite?code=wrong"),
  );
  assertEquals(wrongRes.status, 404);

  // Valid code (case-insensitive / trimmed) -> 200 with minimal preview only
  const okRes = await handler(
    new Request(
      "https://nofobo.uriv.me/api/communities/invite?code=%20Secret-Club%20",
    ),
  );
  assertEquals(okRes.status, 200);
  assertEquals(okRes.headers.get("Cache-Control"), "no-store");

  const payload = await okRes.json();
  assertEquals(payload, {
    community: {
      code: "secret-club",
      name: "Secret Club",
      description: "Welcome friends!",
      coverImageUrl: "https://storage.example/signed-cover",
      tags: ["Burner", "Poly"],
      requirePhone: true,
      askRelationshipStatus: true,
      ownerName: "Maya",
      ownerPhoto: "https://storage.example/signed-avatar",
    },
  });

  // Verify sensitive fields are absent from serialized response
  const rawBody = JSON.stringify(payload);
  assert(!rawBody.includes("comm-secret-uuid"), "must not leak community id");
  assert(
    !rawBody.includes("organizer@example.com"),
    "must not leak adminEmails",
  );
  assert(!rawBody.includes("creator-user-id"), "must not leak creator id");
  assert(!rawBody.includes("Private dating bio"), "must not leak creator bio");
  assert(!rawBody.includes("15550001111"), "must not leak creator phone");
  assert(!rawBody.includes("other-private"), "must not leak other communities");
});

Deno.test("POST /api/communities/join enforces auth, exact code, field validation, and photo ownership", async () => {
  const { db, transactions } = createMockDb({
    tokens: {
      "valid-token": { id: "user-123", email: "alice@example.com" },
    },
    communities: [
      {
        id: "comm-1",
        code: "invite-abc",
        name: "Invite Only",
        requirePhone: true,
        askRelationshipStatus: true,
      },
    ],
    profiles: [],
  });

  const handler = createHandler({ db });

  // Unauthenticated -> 401
  const unauthRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "invite-abc" }),
    }),
  );
  assertEquals(unauthRes.status, 401);

  // Unknown invite code -> 404
  const notFoundRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/join", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-token",
      },
      body: JSON.stringify({
        code: "nonexistent",
        name: "Alice",
        age: 29,
        gender: "woman",
        attractedTo: ["men"],
        relationshipStatus: "Very single",
        phone: "15551234567",
        bio: "Hi!",
        photoUrls: ["profiles/user-123/photo-0"],
      }),
    }),
  );
  assertEquals(notFoundRes.status, 404);

  // Missing required phone & under-18 -> 400
  const invalidRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/join", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-token",
      },
      body: JSON.stringify({
        code: "invite-abc",
        name: "Alice",
        age: 17,
        gender: "woman",
        attractedTo: ["men"],
        relationshipStatus: "Very single",
        bio: "Hi!",
        photoUrls: ["profiles/user-123/photo-0"],
      }),
    }),
  );
  assertEquals(invalidRes.status, 400);

  // Spoofed photo path belonging to another user -> 400
  const spoofPhotoRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/join", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-token",
      },
      body: JSON.stringify({
        code: "invite-abc",
        name: "Alice",
        age: 29,
        gender: "woman",
        attractedTo: ["men"],
        relationshipStatus: "Very single",
        phone: "15551234567",
        bio: "Hi!",
        photoUrls: ["profiles/victim-999/photo-0"],
      }),
    }),
  );
  assertEquals(spoofPhotoRes.status, 400);

  // Valid join -> 200 and links profile to user + community
  const okRes = await handler(
    new Request("https://nofobo.uriv.me/api/communities/join", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer valid-token",
      },
      body: JSON.stringify({
        code: "INVITE-ABC",
        name: "Alice",
        age: 29,
        gender: "woman",
        attractedTo: ["men"],
        relationshipStatus: "Very single",
        phone: "15551234567",
        tags: ["Climber"],
        bio: "Hello there!",
        location: "SF",
        photoUrls: ["profiles/user-123/photo-0-170000"],
      }),
    }),
  );
  assertEquals(okRes.status, 200);
  const okBody = await okRes.json();
  assertEquals(okBody.success, true);
  assertEquals(okBody.communityCode, "invite-abc");
  assert(
    typeof okBody.profileId === "string" && okBody.profileId.length > 0,
    "profileId returned",
  );
  assertEquals(transactions.length, 1);
  assertEquals(transactions[0][0].entity, "profiles");
  assertEquals(transactions[0][0].link, {
    user: "user-123",
    community: "comm-1",
  });
  assertEquals(transactions[0][0].update?.onboardingComplete, true);
  assertEquals(
    transactions[0][0].update?.photoUrl,
    "profiles/user-123/photo-0-170000",
  );
});
