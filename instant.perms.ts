import type { InstantRules } from "@instantdb/react";

const rules = {
  $default: {
    allow: {
      $default: "false",
    },
  },
  attrs: {
    allow: {
      $default: "false",
      create: "false",
    },
  },
  profiles: {
    allow: {
      view:
        "isOwner || isCommunityMember || isCommunityAdmin || isGlobalAdmin || isCommunityCreator || isMatchedWith",
      create: "false",
      update: "isOwner && onlyEditableProfileFields",
      delete:
        "isOwner || isCommunityAdmin || isGlobalAdmin || isCommunityCreator",
    },
    fields: {
      phone:
        "isOwner || isCommunityAdmin || isGlobalAdmin || isCommunityCreator",
    },
    bind: [
      "isOwner",
      "auth.id != null && auth.id in data.ref('user.id')",
      "isCommunityMember",
      "auth.id != null && auth.id in data.ref('community.profiles.user.id')",
      "isCommunityAdmin",
      "auth.email != null && auth.email in data.ref('community.adminEmails')",
      "isGlobalAdmin",
      "auth.email != null && auth.email == 'uri.valevski@gmail.com'",
      "isCommunityCreator",
      "auth.id != null && auth.id in data.ref('community.creator.id')",
      "isMatchedWith",
      "auth.id != null && (auth.id in data.ref('user.matchesAsUser1.user2.id') || auth.id in data.ref('user.matchesAsUser2.user1.id'))",
      "onlyEditableProfileFields",
      "request.modifiedFields.all(f, f in ['name', 'age', 'gender', 'attractedTo', 'relationshipStatus', 'tags', 'bio', 'aiDescription', 'location', 'phone', 'photoUrl', 'photoUrls', 'lookingFor', 'links', 'matchWithStatuses'])",
    ],
  },
  onboardingChats: {
    allow: {
      view: "isOwner",
      create: "isOwner",
      update: "false",
      delete: "isOwner",
    },
    bind: ["isOwner", "auth.id != null && auth.id in data.ref('user.id')"],
  },
  communities: {
    allow: {
      view: "isMember || isAdmin || isGlobalAdmin || isCreator",
      create: "isCreator",
      update: "isAdmin || isGlobalAdmin || isCreator",
      delete: "isAdmin || isGlobalAdmin || isCreator",
    },
    fields: {
      adminEmails: "isAdmin || isGlobalAdmin || isCreator",
    },
    bind: [
      "isMember",
      "auth.id != null && auth.id in data.ref('profiles.user.id')",
      "isAdmin",
      "auth.email != null && auth.email in data.adminEmails",
      "isGlobalAdmin",
      "auth.email != null && auth.email == 'uri.valevski@gmail.com'",
      "isCreator",
      "auth.id != null && auth.id in data.ref('creator.id')",
    ],
  },
  comparisons: {
    allow: {
      view: "isVoter",
      create: "isVoter",
      update: "false",
      delete: "isVoter",
    },
    bind: [
      "isVoter",
      "auth.id != null && auth.id in data.ref('voterProfile.user.id')",
    ],
  },
  eloRatings: {
    allow: {
      view: "isRater || isCommunityAdmin",
      create: "isRater",
      update: "isRater",
      delete: "false",
    },
    bind: [
      "isRater",
      "auth.id != null && auth.id in data.ref('raterProfile.user.id')",
      "isCommunityAdmin",
      "auth.email != null && auth.email in data.ref('raterProfile.community.adminEmails')",
    ],
  },
  matchCycles: {
    allow: {
      view: "auth.id != null",
      create: "false",
      update: "false",
      delete: "false",
    },
  },
  matches: {
    allow: {
      view: "isParticipant",
      create: "false",
      update: "isParticipant && onlyRevealed",
      delete: "false",
    },
    bind: [
      "isParticipant",
      "auth.id != null && (auth.id in data.ref('user1.id') || auth.id in data.ref('user2.id'))",
      "onlyRevealed",
      "request.modifiedFields.all(f, f in ['revealed'])",
    ],
  },
  chatMessages: {
    allow: {
      view: "isMatchParticipant",
      create: "isSenderAndMatchParticipant",
      update: "false",
      delete: "false",
    },
    bind: [
      "isMatchParticipant",
      "auth.id != null && (auth.id in data.ref('match.user1.id') || auth.id in data.ref('match.user2.id'))",
      "isSenderAndMatchParticipant",
      "auth.id != null && auth.id in data.ref('sender.id') && (auth.id in data.ref('match.user1.id') || auth.id in data.ref('match.user2.id'))",
    ],
  },
  $users: {
    allow: {
      view: "auth.id != null",
      create: "data.email != null",
      update: "false",
      delete: "false",
    },
    fields: {
      email: "auth.id != null && auth.id == data.id",
    },
  },
  $files: {
    allow: {
      view:
        "auth.id != null && ruleParams.path != null && ruleParams.path != '' && data.path == ruleParams.path",
      create: "auth.id != null",
      update: "false",
      delete: "false",
    },
  },
} satisfies InstantRules;

export default rules;
