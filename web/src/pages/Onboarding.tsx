import { useState, useRef, useEffect, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { id } from "@instantdb/react";
import db from "../db.ts";
import { API_URL } from "../../../constants.ts";
import { extractPath } from "../utils/storage.ts";
import {
  fetchCommunityInvite,
  type CommunityInvitePreview,
} from "../utils/communityInvite.ts";
import StorageImage from "../components/StorageImage.tsx";
import Spinner from "../components/Spinner.tsx";
import AlgoComic from "../components/AlgoComic.tsx";
import { normalizePhone } from "../utils/phone.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const firstOf = (x: any) => (Array.isArray(x) ? x[0] : x);

const RELATIONSHIP_STATUSES = [
  "Very single",
  "Somewhat single",
  "In a non-exclusive relationship",
  "I’m in a relationship but want to make new connections",
];

const MAX_PHOTOS = 6;

function generateRandomCode(length = 8): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";
  const randomValues = new Uint8Array(length);
  crypto.getRandomValues(randomValues);
  for (let i = 0; i < length; i++) {
    result += chars[randomValues[i] % chars.length];
  }
  return result;
}

interface PhotoItem {
  file: File;
  preview: string;
}

export default function Onboarding() {
  const navigate = useNavigate();
  const { user } = db.useAuth();
  const [searchParams] = useSearchParams();
  const isNew = searchParams.get("new") === "1";
  const initialCodeParam = searchParams.get("code")?.trim().toLowerCase() || "";

  // Step: "choose", "code", "create_community", or "profile"
  const [step, setStep] = useState<"choose" | "code" | "create_community" | "profile">(
    initialCodeParam ? "profile" : "choose",
  );

  // Form state
  const [communityCode, setCommunityCode] = useState(initialCodeParam);
  const [newCommunityName, setNewCommunityName] = useState("");
  const [newCommunityDescription, setNewCommunityDescription] = useState("");
  const [newCommunityCoverFile, setNewCommunityCoverFile] = useState<File | null>(null);
  const [newCommunityCoverPreview, setNewCommunityCoverPreview] = useState("");
  const [newCommunityTags, setNewCommunityTags] = useState("");
  const [newCommunityAskRelationshipStatus, setNewCommunityAskRelationshipStatus] = useState(false);
  const [creatingCommunity, setCreatingCommunity] = useState(false);
  const [showComicOnProfile, setShowComicOnProfile] = useState(false);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [invitedCommunity, setInvitedCommunity] =
    useState<CommunityInvitePreview | null>(null);
  const [loadingInvite, setLoadingInvite] = useState(Boolean(initialCodeParam));
  const [checkingCode, setCheckingCode] = useState(false);
  const [codeError, setCodeError] = useState("");
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [gender, setGender] = useState("");
  const [attractedTo, setAttractedTo] = useState<string[]>([]);
  const [relationshipStatus, setRelationshipStatus] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [bio, setBio] = useState("");
  const [location, setLocation] = useState("");
  const [phone, setPhone] = useState("");
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [existingPhotoUrls, setExistingPhotoUrls] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const photoInputRef = useRef<HTMLInputElement>(null);
  const hasPrefilledRef = useRef(false);
  const handledCodeParamRef = useRef<string | null>(null);

  // Check only the signed-in user's own profiles (never enumerate communities)
  const { data, isLoading: loadingData } = db.useQuery(
    user
      ? {
          profiles: {
            $: {
              where: { "user.id": user.id },
            },
            community: {},
          },
        }
      : null,
  );

  const completedProfiles = useMemo(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    () => (data?.profiles || []).filter((p: any) => p.onboardingComplete),
    [data?.profiles],
  );

  // Auto-fill and validate community code from query param via scoped server lookup
  useEffect(() => {
    const codeParam = searchParams.get("code")?.trim().toLowerCase();
    if (!codeParam) {
      handledCodeParamRef.current = null;
      setLoadingInvite(false);
      return;
    }
    if (loadingData) return;

    // If user already has a completed profile in this community, go straight to compare
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const alreadyInCommunity = completedProfiles.some((p: any) => firstOf(p.community)?.code === codeParam);
    if (alreadyInCommunity && !isNew) {
      localStorage.setItem("activeCommunityCode", codeParam);
      navigate("/app/compare");
      return;
    }

    if (handledCodeParamRef.current === codeParam) {
      setLoadingInvite(false);
      return;
    }
    handledCodeParamRef.current = codeParam;

    let resolved = false;
    const controller = new AbortController();
    setLoadingInvite(true);
    fetchCommunityInvite(codeParam, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      resolved = true;
      setLoadingInvite(false);
      if (result.status === "ok") {
        setInvitedCommunity(result.community);
        setCommunityCode(result.community.code);
        setCodeError("");
        setStep("profile");
      } else if (result.status === "not_found") {
        setInvitedCommunity(null);
        setCodeError(`Invalid community code: "${codeParam}"`);
        setStep("code");
      } else {
        setInvitedCommunity(null);
        setCodeError(result.message || "Failed to load community invite.");
        setStep("code");
      }
    });

    return () => {
      if (!resolved) {
        handledCodeParamRef.current = null;
      }
      controller.abort();
    };
  }, [searchParams, loadingData, completedProfiles, isNew, navigate]);

  // Active invite preview matching the selected community code
  const currentCommunity = useMemo(() => {
    const normalized = communityCode.trim().toLowerCase();
    return invitedCommunity?.code === normalized ? invitedCommunity : undefined;
  }, [communityCode, invitedCommunity]);

  const availableTags: string[] = useMemo(
    () => (Array.isArray(currentCommunity?.tags) ? currentCommunity.tags : []),
    [currentCommunity?.tags],
  );
  const requirePhone = !!currentCommunity?.requirePhone;
  const askRelationshipStatus = !!currentCommunity?.askRelationshipStatus || currentCommunity?.code === "burningdesire";

  const handleCodeSubmit = async () => {
    if (checkingCode) return;
    const code = communityCode.trim().toLowerCase();
    if (!code) {
      setCodeError("Please enter a community code");
      return;
    }

    setCheckingCode(true);
    setCodeError("");
    const result = await fetchCommunityInvite(code);
    setCheckingCode(false);

    if (result.status === "ok") {
      setInvitedCommunity(result.community);
      setCommunityCode(result.community.code);
      setStep("profile");
    } else if (result.status === "not_found") {
      setCodeError("Invalid community code. Ask your organizer or create a new community.");
    } else {
      setCodeError(result.message || "Failed to verify community code. Please try again.");
    }
  };

  const handleCreateCommunity = async () => {
    if (creatingCommunity) return;
    const commName = newCommunityName.trim();
    if (!commName) {
      setCodeError("Please enter a community name");
      return;
    }

    setCreatingCommunity(true);
    setCodeError("");

    try {
      const communityId = id();
      const tagsArray = newCommunityTags
        ? newCommunityTags.split(",").map(t => t.trim()).filter(Boolean)
        : [];

      let coverImageUrl: string | undefined;
      if (newCommunityCoverFile) {
        const coverPath = `communities/${communityId}/cover-${Date.now()}`;
        await db.storage.uploadFile(coverPath, newCommunityCoverFile);
        coverImageUrl = coverPath;
      }

      let code = "";
      let created = false;
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        code = generateRandomCode(8);
        const commData = {
          name: commName,
          code,
          description: newCommunityDescription.trim() || undefined,
          coverImageUrl,
          tags: tagsArray.length > 0 ? tagsArray : undefined,
          askRelationshipStatus: newCommunityAskRelationshipStatus ? true : undefined,
          createdAt: Date.now(),
        };
        try {
          await db.transact([
            db.tx.communities[communityId]
              .update(commData)
              .link({ creator: user!.id }),
          ]);
          created = true;
          break;
        } catch (err) {
          lastErr = err;
          const errObj = err as { body?: { type?: string; message?: string }; message?: string };
          const msg = errObj?.body?.message || errObj?.message || "";
          if (errObj?.body?.type !== "record-not-unique" && !/unique/i.test(msg)) {
            throw err;
          }
        }
      }
      if (!created) throw lastErr ?? new Error("Failed to create community");

      const existingProfile = completedProfiles[0];
      const existingOwnerPhoto =
        existingProfile?.photoUrl ||
        (Array.isArray(existingProfile?.photoUrls) ? existingProfile.photoUrls[0] : null) ||
        null;
      setInvitedCommunity({
        code,
        name: commName,
        description: newCommunityDescription.trim() || null,
        coverImageUrl: newCommunityCoverPreview || coverImageUrl || null,
        tags: tagsArray,
        requirePhone: false,
        askRelationshipStatus: newCommunityAskRelationshipStatus,
        ownerName: existingProfile?.name || null,
        ownerPhoto: existingOwnerPhoto ? extractPath(existingOwnerPhoto) : null,
      });
      localStorage.setItem("activeCommunityCode", code);
      setCommunityCode(code);
      setStep("profile");
    } catch (e) {
      setCodeError(e instanceof Error ? e.message : "Failed to create community");
    } finally {
      setCreatingCommunity(false);
    }
  };

  const handlePhotoSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    const remainingSlots = MAX_PHOTOS - existingPhotoUrls.length - photos.length;
    const filesToAdd = files.slice(0, remainingSlots);

    const newPhotos = filesToAdd.map(file => ({
      file,
      preview: URL.createObjectURL(file),
    }));

    setPhotos(prev => [...prev, ...newPhotos]);
    setSaveError("");
    if (photoInputRef.current) photoInputRef.current.value = "";
  };

  const removePhoto = (index: number) => {
    setPhotos(prev => {
      const newPhotos = [...prev];
      URL.revokeObjectURL(newPhotos[index].preview);
      newPhotos.splice(index, 1);
      return newPhotos;
    });
  };

  const removeExistingPhoto = (index: number) => {
    setExistingPhotoUrls(prev => {
      const newUrls = [...prev];
      newUrls.splice(index, 1);
      return newUrls;
    });
  };

  // Redirect already-onboarded users only if they landed on /app/onboarding directly without ?new=1 or ?code=
  useEffect(() => {
    const codeParam = searchParams.get("code")?.trim().toLowerCase();
    if (completedProfiles.length > 0 && !isNew && !codeParam && step === "choose" && !saving) {
      navigate("/app/compare");
    }
  }, [completedProfiles.length, isNew, searchParams, step, saving, navigate]);

  // Pre-fill profile form once from existing profile if user already has one
  useEffect(() => {
    if (completedProfiles.length > 0 && !hasPrefilledRef.current) {
      hasPrefilledRef.current = true;
      const p = completedProfiles[0];
      setName(prev => prev || p.name || "");
      setAge(prev => prev || p.age?.toString() || "");
      setGender(prev => prev || p.gender || "");
      setAttractedTo(prev => {
        if (prev.length > 0) return prev;
        const raw = p.attractedTo;
        if (Array.isArray(raw)) return raw;
        if (raw && typeof raw === "string" && raw.startsWith("[")) {
          try {
            return JSON.parse(raw);
          } catch {
            /* fall through */
          }
        }
        if (raw === "both") return ["men", "women"];
        if (raw) return [raw];
        return [];
      });
      setRelationshipStatus(prev => prev || p.relationshipStatus || "");
      setBio(prev => prev || p.bio || "");
      setLocation(prev => prev || p.location || "");
      setPhone(prev => prev || p.phone || "");

      const urls = Array.isArray(p.photoUrls) ? p.photoUrls : [];
      if (urls.length > 0) {
        setExistingPhotoUrls(urls);
      } else if (p.photoUrl) {
        setExistingPhotoUrls([p.photoUrl]);
      }
    }
  }, [completedProfiles]);

  // Scope pre-filled tags to the selected community's availableTags without causing render loops
  useEffect(() => {
    if (!currentCommunity || completedProfiles.length === 0) return;
    const p = completedProfiles[0];
    const sourceTags: string[] = Array.isArray(p?.tags) ? p.tags : [];
    const filteredTags = sourceTags.filter((t: string) => availableTags.includes(t));
    setTags(prev => {
      if (prev.length > 0) return prev;
      if (prev.length === filteredTags.length && prev.every((t, i) => t === filteredTags[i])) {
        return prev;
      }
      return filteredTags;
    });
  }, [currentCommunity, availableTags, completedProfiles]);

  const toggleTag = (tag: string) => {
    setTags((prev: string[]) =>
      prev.includes(tag)
        ? prev.filter((t: string) => t !== tag)
        : [...prev, tag],
    );
  };

  const parsedAge = parseInt(age, 10);
  const isFormValid = Boolean(
    name.trim() &&
    age &&
    !isNaN(parsedAge) &&
    parsedAge >= 18 &&
    gender &&
    attractedTo.length > 0 &&
    (!askRelationshipStatus || relationshipStatus) &&
    bio.trim() &&
    (!requirePhone || phone.trim()) &&
    (photos.length > 0 || existingPhotoUrls.length > 0),
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || saving) return;

    if (!isFormValid) {
      const missing: string[] = [];
      if (!name.trim()) missing.push("name");
      if (!age || isNaN(parsedAge) || parsedAge < 18) missing.push("age (18+)");
      if (requirePhone && !phone.trim()) missing.push("phone number");
      if (!gender) missing.push("gender");
      if (attractedTo.length === 0) missing.push("who you're attracted to");
      if (askRelationshipStatus && !relationshipStatus) missing.push("relationship status");
      if (photos.length === 0 && existingPhotoUrls.length === 0) missing.push("at least 1 photo");
      if (!bio.trim()) missing.push("bio");
      setSaveError(`Please fill out required fields: ${missing.join(", ")}`);
      return;
    }

    setSaving(true);
    setSaveError("");
    try {
      const targetCode = communityCode.trim().toLowerCase();
      if (!targetCode) {
        setSaveError("Community not found. Please go back and select a valid community.");
        return;
      }

      // Upload photos
      const finalPhotoUrls: string[] = [...existingPhotoUrls].map(extractPath);
      for (let i = 0; i < photos.length; i++) {
        const photoPath = `profiles/${user.id}/photo-${i}-${Date.now()}`;
        await db.storage.uploadFile(photoPath, photos[i].file);
        finalPhotoUrls.push(photoPath);
      }

      const res = await fetch(`${API_URL}/api/communities/join`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${user.refresh_token ?? ""}`,
        },
        body: JSON.stringify({
          code: targetCode,
          name: name.trim(),
          age: parsedAge,
          gender,
          attractedTo,
          relationshipStatus: askRelationshipStatus
            ? (relationshipStatus || undefined)
            : undefined,
          tags,
          bio: bio.trim(),
          location: location.trim() || undefined,
          phone: normalizePhone(phone) || undefined,
          photoUrls: finalPhotoUrls,
        }),
      });

      const resData = await res.json().catch(() => null);
      if (!res.ok) {
        setSaveError(
          resData?.error || "Failed to join community. Please check your invite code and try again.",
        );
        return;
      }

      localStorage.setItem("activeCommunityCode", targetCode);
      navigate("/app/compare");
    } catch (e) {
      console.error("Save profile error:", e);
      setSaveError(
        e instanceof Error ? e.message : "Failed to save profile. Try again.",
      );
    } finally {
      setSaving(false);
    }
  };

  if (!user) return null;

  if (initialCodeParam && (loadingData || loadingInvite) && !currentCommunity) {
    return (
      <div className="min-h-screen bg-[#0f0a1a] flex items-center justify-center">
        <Spinner message="Loading community invite..." size="lg" />
      </div>
    );
  }

  // Step 0: Choose between entering a community code or creating a new community
  if (step === "choose") {
    return (
      <div className="min-h-screen bg-[#0f0a1a] flex flex-col">
        <div className="border-b border-grape-900/50 px-6 py-4">
          <div className="max-w-2xl mx-auto flex items-center justify-between">
            <span
              onClick={() => navigate("/")}
              className="text-xl font-black text-white cursor-pointer hover:text-grape-300 transition-colors"
            >
              NOFOBO
            </span>
            {completedProfiles.length > 0 && (
              <button
                onClick={() => navigate("/app/compare")}
                className="text-grape-400 text-sm hover:text-white"
              >
                Back
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md w-full text-center">
            <h1 className="text-4xl font-black text-white mb-3">
              Join or create a community
            </h1>
            <p className="text-grape-400 mb-8">
              Enter an invite code from your organizer, or start a new community of your own.
            </p>

            <div className="space-y-4">
              <button
                onClick={() => {
                  setStep("code");
                  setCodeError("");
                }}
                className="w-full bg-gradient-to-r from-grape-600 to-purple-500 hover:from-grape-500 hover:to-purple-400 text-white py-4 rounded-xl font-bold text-lg transition-all"
              >
                Enter Community Code
              </button>

              <button
                onClick={() => {
                  setStep("create_community");
                  setCodeError("");
                }}
                className="w-full bg-grape-950 border border-grape-700 hover:border-grape-500 hover:bg-grape-900 text-white py-4 rounded-xl font-bold text-lg transition-all"
              >
                Create a Community
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Step 1a: Enter Community Code
  if (step === "code") {
    return (
      <div className="min-h-screen bg-[#0f0a1a] flex flex-col">
        <div className="border-b border-grape-900/50 px-6 py-4">
          <div className="max-w-2xl mx-auto flex items-center justify-between">
            <span
              onClick={() => navigate("/")}
              className="text-xl font-black text-white cursor-pointer hover:text-grape-300 transition-colors"
            >
              NOFOBO
            </span>
            <button
              onClick={() => {
                setStep("choose");
                setCodeError("");
              }}
              className="text-grape-400 text-sm hover:text-white"
            >
              Back
            </button>
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md w-full text-center">
            <h1 className="text-4xl font-black text-white mb-3">
              Enter your community code
            </h1>
            <p className="text-grape-400 mb-8">
              Your organizer should have shared a code with you. This keeps your
              community private.
            </p>

            <input
              type="text"
              value={communityCode}
              onChange={(e) => {
                setCommunityCode(e.target.value);
                setCodeError("");
              }}
              onKeyDown={(e) => e.key === "Enter" && handleCodeSubmit()}
              className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-4 text-white text-center text-lg placeholder:text-grape-500 focus:outline-none focus:border-grape-400 mb-3"
              placeholder="community code"
              autoFocus
            />

            {codeError && (
              <p className="text-red-400 text-sm mb-3">{codeError}</p>
            )}

            <button
              onClick={handleCodeSubmit}
              disabled={!communityCode.trim() || checkingCode}
              className="w-full bg-gradient-to-r from-grape-600 to-purple-500 hover:from-grape-500 hover:to-purple-400 disabled:opacity-50 disabled:cursor-not-allowed text-white py-4 rounded-xl font-bold text-lg transition-all"
            >
              {checkingCode ? "Checking..." : "Continue"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Step 1b: Create Community
  if (step === "create_community") {
    return (
      <div className="min-h-screen bg-[#0f0a1a] flex flex-col">
        <div className="border-b border-grape-900/50 px-6 py-4">
          <div className="max-w-2xl mx-auto flex items-center justify-between">
            <span
              onClick={() => navigate("/")}
              className="text-xl font-black text-white cursor-pointer hover:text-grape-300 transition-colors"
            >
              NOFOBO
            </span>
            <button
              onClick={() => {
                setStep("choose");
                setCodeError("");
              }}
              className="text-grape-400 text-sm hover:text-white"
            >
              Back
            </button>
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md w-full text-center">
            <h1 className="text-4xl font-black text-white mb-3">
              Create a community
            </h1>
            <p className="text-grape-400 mb-8">
              Give your community a name to get started.
            </p>

            <div className="space-y-4 mb-8 text-left">
              <div>
                <label className="block text-grape-200 text-sm mb-1.5 font-medium">
                  Community Name
                </label>
                <input
                  type="text"
                  value={newCommunityName}
                  onChange={(e) => {
                    setNewCommunityName(e.target.value);
                    setCodeError("");
                  }}
                  onKeyDown={(e) => e.key === "Enter" && handleCreateCommunity()}
                  className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3.5 text-white text-base placeholder:text-grape-500 focus:outline-none focus:border-grape-400"
                  placeholder="e.g. Burners, Loveolution"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-grape-200 text-sm mb-1.5 font-medium">
                  Welcome Message from You <span className="text-grape-400 font-normal">(optional)</span>
                </label>
                <textarea
                  value={newCommunityDescription}
                  onChange={(e) => setNewCommunityDescription(e.target.value)}
                  className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white text-sm placeholder:text-grape-500 focus:outline-none focus:border-grape-400 h-24 resize-none"
                  placeholder="Shown on the invite screen (e.g. Welcome! Fill out your profile before Friday night so we can run matching...)"
                />
              </div>

              <div>
                <label className="block text-grape-200 text-sm mb-1.5 font-medium">
                  Banner Image <span className="text-grape-400 font-normal">(optional)</span>
                </label>
                <input
                  ref={coverInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 5 * 1024 * 1024) {
                      setCodeError("Banner image must be under 5MB");
                      return;
                    }
                    setNewCommunityCoverFile(file);
                    setNewCommunityCoverPreview(URL.createObjectURL(file));
                  }}
                />
                {newCommunityCoverPreview ? (
                  <div className="relative w-full h-32 rounded-xl overflow-hidden border border-grape-600">
                    <img
                      src={newCommunityCoverPreview}
                      alt="Community Banner Preview"
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setNewCommunityCoverFile(null);
                        setNewCommunityCoverPreview("");
                        if (coverInputRef.current) coverInputRef.current.value = "";
                      }}
                      className="absolute top-2 right-2 bg-red-500 hover:bg-red-400 text-white rounded-full w-7 h-7 flex items-center justify-center text-xs font-bold shadow-md"
                    >
                      ✕
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => coverInputRef.current?.click()}
                    className="w-full py-4 border-2 border-dashed border-grape-700/80 bg-grape-950/40 hover:border-grape-500 rounded-xl text-grape-300 hover:text-white text-sm font-medium transition-colors"
                  >
                    + Upload Banner Image
                  </button>
                )}
              </div>

              <div>
                <label className="block text-grape-200 text-sm mb-1.5 font-medium">
                  Custom Profile Tags <span className="text-grape-400 font-normal">(optional)</span>
                </label>
                <input
                  type="text"
                  value={newCommunityTags}
                  onChange={(e) => {
                    setNewCommunityTags(e.target.value);
                  }}
                  onKeyDown={(e) => e.key === "Enter" && handleCreateCommunity()}
                  className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white text-sm placeholder:text-grape-500 focus:outline-none focus:border-grape-400"
                  placeholder="e.g. Climber, Foodie, Poly, Burner"
                />
                <p className="text-grape-400 text-xs mt-1.5">Comma-separated list of tags for members to pick from.</p>
              </div>

              <div className="flex items-center justify-between py-2 px-1 text-left gap-3">
                <div>
                  <span className="text-grape-200 text-sm font-medium block">Ask for Relationship Status</span>
                  <span className="text-grape-400 text-xs block">Include relationship status field on member profiles</span>
                </div>
                <button
                  type="button"
                  onClick={() => setNewCommunityAskRelationshipStatus(prev => !prev)}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 items-center rounded-full transition-colors ${
                    newCommunityAskRelationshipStatus ? "bg-grape-500" : "bg-grape-800"
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      newCommunityAskRelationshipStatus ? "translate-x-6" : "translate-x-1"
                    }`}
                  />
                </button>
              </div>
            </div>

            {codeError && (
              <p className="text-red-400 text-sm mb-3">{codeError}</p>
            )}

            <button
              onClick={handleCreateCommunity}
              disabled={!newCommunityName.trim() || creatingCommunity}
              className="w-full bg-gradient-to-r from-grape-600 to-purple-500 hover:from-grape-500 hover:to-purple-400 disabled:opacity-50 disabled:cursor-not-allowed text-white py-4 rounded-xl font-bold text-lg transition-all"
            >
              {creatingCommunity ? "Creating..." : "Create & Continue"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const ownerName: string | undefined = currentCommunity?.ownerName || undefined;
  const ownerPhoto: string | undefined = currentCommunity?.ownerPhoto || undefined;
  const ownerMessage: string | undefined = currentCommunity?.description?.trim();

  // Step 2: Profile form
  return (
    <div className="min-h-screen bg-[#0f0a1a] flex flex-col">
      {/* Header */}
      <div className="border-b border-grape-900/50 px-6 py-4 relative z-10">
        <div className="max-w-2xl mx-auto flex items-center justify-between">
          <span
            onClick={() => navigate("/")}
            className="text-xl font-black text-white cursor-pointer hover:text-grape-300 transition-colors"
          >
            NOFOBO
          </span>
          <span className="text-grape-400 text-sm">Create Your Profile</span>
        </div>
      </div>

      {currentCommunity?.coverImageUrl && (
        <div className="w-full h-48 sm:h-64 relative border-b border-grape-900/50">
          {currentCommunity.coverImageUrl.startsWith("http") ||
            currentCommunity.coverImageUrl.startsWith("blob:")
            ? (
              <img
                src={currentCommunity.coverImageUrl}
                alt=""
                className="w-full h-full object-cover"
              />
            )
            : (
              <StorageImage
                pathOrUrl={currentCommunity.coverImageUrl}
                className="w-full h-full object-cover"
              />
            )}
          <div className="absolute inset-0 bg-gradient-to-t from-[#0f0a1a] to-transparent"></div>
        </div>
      )}

      <div className={`flex-1 max-w-2xl mx-auto w-full px-6 ${currentCommunity?.coverImageUrl ? 'py-4' : 'py-8'}`}>
        <div className="text-center mb-6 relative z-10">
          <div className="inline-block mb-3 px-3 py-1 rounded-full bg-grape-900/80 border border-grape-700 text-grape-300 text-xs font-semibold uppercase tracking-wider">
            Community Invite · Profile Setup
          </div>
          <h1 className="text-2xl sm:text-4xl font-black text-white mb-2 drop-shadow-md leading-tight">
            Find your stable match in{" "}
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-grape-300 to-purple-200">
              {currentCommunity?.name || "this"}
            </span>{" "}
            community
          </h1>
          <p className="text-grape-300 text-sm max-w-lg mx-auto leading-relaxed drop-shadow-md">
            Create your profile below. As everyone joins, you'll compare pairs of members and our Nobel Prize–winning algorithm will find your <strong>1 optimal match</strong>.
          </p>
        </div>

        {/* Community Owner Text / Organizer Welcome */}
        {(ownerMessage || ownerName) && (
          <div className="mb-6 bg-grape-950/70 border border-grape-700/80 rounded-xl p-4 text-left">
            <div className="flex items-center gap-3 mb-2">
              {ownerPhoto ? (
                ownerPhoto.startsWith("http") || ownerPhoto.startsWith("blob:") ? (
                  <img
                    src={ownerPhoto}
                    alt={ownerName || "Organizer"}
                    className="w-9 h-9 rounded-full object-cover border border-grape-500 flex-shrink-0"
                  />
                ) : (
                  <StorageImage
                    pathOrUrl={ownerPhoto}
                    alt={ownerName || "Organizer"}
                    className="w-9 h-9 rounded-full object-cover border border-grape-500 flex-shrink-0"
                  />
                )
              ) : (
                <div className="w-9 h-9 rounded-full bg-gradient-to-br from-grape-500 to-purple-500 flex items-center justify-center text-white font-bold text-sm flex-shrink-0">
                  {(ownerName || currentCommunity?.name || "O").charAt(0).toUpperCase()}
                </div>
              )}
              <div>
                <div className="text-white text-xs sm:text-sm font-bold">
                  {ownerName ? `Hosted by ${ownerName}` : `${currentCommunity?.name || "Community"} Organizer`}
                </div>
                <div className="text-grape-400 text-xs">Community Owner</div>
              </div>
            </div>
            {ownerMessage ? (
              <p className="text-grape-200 text-sm leading-relaxed whitespace-pre-wrap pl-1">
                “{ownerMessage}”
              </p>
            ) : (
              <p className="text-grape-300 text-xs sm:text-sm leading-relaxed pl-1">
                Welcome to <strong>{currentCommunity?.name}</strong>! Set up your profile below so we can match everyone 1-on-1.
              </p>
            )}
          </div>
        )}

        {/* Collapsible What is a Stable Match + Comic */}
        <div className="mb-8 bg-grape-950/50 border border-grape-800/80 rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowComicOnProfile((prev) => !prev)}
            className="w-full px-4 py-3.5 flex items-center justify-between text-left hover:bg-grape-900/40 transition-colors"
          >
            <div>
              <span className="text-white text-sm font-bold block">
                What is a stable match?
              </span>
              <span className="text-grape-300 text-xs block">
                See the 8-panel comic explaining how the Gale-Shapley algorithm works
              </span>
            </div>
            <span className="text-grape-300 text-xs font-semibold px-2.5 py-1 rounded-lg bg-grape-900 border border-grape-700 flex-shrink-0 ml-3">
              {showComicOnProfile ? "Hide Comic ▲" : "View Comic ▼"}
            </span>
          </button>

          {showComicOnProfile && (
            <div className="p-4 sm:p-6 border-t border-grape-800/80 space-y-4">
              <p className="text-grape-200 text-xs sm:text-sm leading-relaxed">
                Instead of juggling 20 chats and wondering if there's a "better option" out there (<strong>FOBO</strong>), everyone privately compares two profiles at a time. Those picks build your private ELO ranking, and the Nobel Prize–winning <strong>Gale-Shapley algorithm</strong> pairs everyone so no two people would rather be with each other than their match.
              </p>
              <AlgoComic />
            </div>
          )}
        </div>

        {completedProfiles.length > 0 && (
          <div className="mb-8 bg-grape-950/80 border border-grape-700/80 rounded-xl p-4 text-center">
            <p className="text-grape-200 text-sm">
              ✨ We pre-filled your details from your existing profile — review below and click <strong>Join {currentCommunity?.name || "Community"}</strong>!
            </p>
          </div>
        )}

        <div className="space-y-6 pb-8">
          {/* Name & Age */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-grape-200 text-sm mb-2 font-medium">
                Your first name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white placeholder:text-grape-500 focus:outline-none focus:border-grape-400"
                placeholder="Alex"
              />
            </div>

            <div>
              <label className="block text-grape-200 text-sm mb-2 font-medium">
                Your age
              </label>
              <input
                type="number"
                inputMode="numeric"
                value={age}
                onChange={(e) => setAge(e.target.value)}
                className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white placeholder:text-grape-500 focus:outline-none focus:border-grape-400"
                placeholder="28"
                min="18"
                max="120"
              />
            </div>
          </div>

          {/* Location */}
          <div>
            <label className="block text-grape-200 text-sm mb-2 font-medium">
              Location <span className="text-grape-400 font-normal">(optional)</span>
            </label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white placeholder:text-grape-500 focus:outline-none focus:border-grape-400"
              placeholder="San Francisco, CA"
            />
          </div>

          {/* Phone */}
          {(requirePhone || phone.trim() !== "") && (
            <div>
              <label className="block text-grape-200 text-sm mb-2 font-medium">
                Phone Number {requirePhone && <span className="text-red-400">*</span>}
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white placeholder:text-grape-500 focus:outline-none focus:border-grape-400"
                placeholder="+1 (555) 123-4567"
              />
              <p className="text-grape-400 text-xs mt-2">Only visible to community admins.</p>
            </div>
          )}

          {/* Gender */}
          <div>
            <label className="block text-grape-200 text-sm mb-2 font-medium">
              I look like a
            </label>
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
              {["man", "woman", "nonbinary"].map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => setGender(g)}
                  className={`py-3 px-2 rounded-xl border font-medium capitalize text-sm sm:text-base transition-all ${
                    gender === g
                      ? "border-grape-400 bg-grape-600/30 text-white shadow-sm"
                      : "border-grape-700/80 bg-grape-950/40 text-grape-300 hover:border-grape-500"
                  }`}
                >
                  {g === "nonbinary" ? "non-binary" : g}
                </button>
              ))}
            </div>
          </div>

          {/* Attracted To */}
          <div>
            <label className="block text-grape-200 text-sm mb-2 font-medium">
              I'm attracted to people who look like
            </label>
            <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
              {[
                { value: "men", label: "Men" },
                { value: "women", label: "Women" },
                { value: "nonbinary", label: "Non-binary" },
              ].map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setAttractedTo((prev) =>
                    prev.includes(opt.value)
                      ? prev.filter((v) => v !== opt.value)
                      : [...prev, opt.value]
                  )}
                  className={`py-3 px-2 rounded-xl border font-medium text-sm sm:text-base transition-all ${
                    attractedTo.includes(opt.value)
                      ? "border-grape-400 bg-grape-600/30 text-white shadow-sm"
                      : "border-grape-700/80 bg-grape-950/40 text-grape-300 hover:border-grape-500"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-grape-400 text-xs mt-2">Select all that apply</p>
          </div>

          {/* Relationship Status */}
          {askRelationshipStatus && (
            <div>
              <label className="block text-grape-200 text-sm mb-2 font-medium">
                My relationship status
              </label>
              <div className="grid grid-cols-1 gap-2">
                {RELATIONSHIP_STATUSES.map((status) => (
                  <button
                    key={status}
                    type="button"
                    onClick={() => setRelationshipStatus(status)}
                    className={`py-3 px-4 rounded-xl border font-medium text-left text-sm sm:text-base transition-all ${
                      relationshipStatus === status
                        ? "border-grape-400 bg-grape-600/30 text-white shadow-sm"
                        : "border-grape-700/80 bg-grape-950/40 text-grape-300 hover:border-grape-500"
                    }`}
                  >
                    {status}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Tags */}
          {availableTags.length > 0 && (
            <div>
              <label className="block text-grape-200 text-sm mb-2 font-medium">
                Tags <span className="text-grape-400 font-normal">(optional — select any that apply)</span>
              </label>
              <div className="flex flex-wrap gap-2">
                {availableTags.map((tag: string) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => toggleTag(tag)}
                    className={`px-4 py-2 rounded-full border text-sm font-medium transition-all ${
                      tags.includes(tag)
                        ? "border-grape-400 bg-grape-600/30 text-white"
                        : "border-grape-700/80 bg-grape-950/40 text-grape-300 hover:border-grape-500"
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Photos */}
          <div>
            <label className="block text-grape-200 text-sm mb-2 font-medium">
              Photos <span className="text-grape-400 font-normal">(at least 1 · {existingPhotoUrls.length + photos.length}/{MAX_PHOTOS})</span>
            </label>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handlePhotoSelect}
              className="hidden"
            />
            <div className="grid grid-cols-3 gap-3">
              {existingPhotoUrls.map((url, i) => (
                <div key={`existing-${i}`} className="relative aspect-square">
                  <StorageImage
                    pathOrUrl={url}
                    alt={`Existing Photo ${i + 1}`}
                    className="w-full h-full object-cover rounded-xl border-2 border-grape-500"
                  />
                  <button
                    type="button"
                    onClick={() => removeExistingPhoto(i)}
                    className="absolute -top-2 -right-2 w-7 h-7 bg-red-500 hover:bg-red-400 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-md transition-colors"
                  >
                    ✕
                  </button>
                </div>
              ))}
              {photos.map((photo, i) => (
                <div key={`new-${i}`} className="relative aspect-square">
                  <StorageImage
                    pathOrUrl={photo.preview}
                    alt={`Photo ${i + 1}`}
                    className="w-full h-full object-cover rounded-xl border-2 border-grape-500"
                  />
                  <button
                    type="button"
                    onClick={() => removePhoto(i)}
                    className="absolute -top-2 -right-2 w-7 h-7 bg-red-500 hover:bg-red-400 rounded-full flex items-center justify-center text-white text-xs font-bold shadow-md transition-colors"
                  >
                    ✕
                  </button>
                </div>
              ))}
              {(existingPhotoUrls.length + photos.length) < MAX_PHOTOS && (
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="aspect-square border-2 border-dashed border-grape-700 bg-grape-950/40 rounded-xl text-grape-300 hover:border-grape-500 hover:text-white transition-colors flex flex-col items-center justify-center gap-1"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    className="h-8 w-8"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 4v16m8-8H4"
                    />
                  </svg>
                  <span className="text-xs font-medium">Add photo</span>
                </button>
              )}
            </div>
            <p className="text-grape-400 text-xs mt-2">Max 5MB each</p>
          </div>

          {/* Bio */}
          <div>
            <label className="block text-grape-200 text-sm mb-2 font-medium">
              About you
            </label>
            <textarea
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="w-full bg-grape-950/60 border border-grape-700/80 rounded-xl px-4 py-3 text-white placeholder:text-grape-500 focus:outline-none focus:border-grape-400 h-32 resize-none"
              placeholder="Write a bit about yourself, what you're into, what you're looking for..."
            />
          </div>

          {/* Error */}
          {saveError && (
            <p className="text-red-400 text-sm text-center">{saveError}</p>
          )}

          {/* Submit */}
          <p className="text-center text-grape-400 text-xs leading-relaxed">
            By joining, you confirm you are at least <strong className="text-grape-200">18 years old</strong> and agree to our{" "}
            <a
              href="/terms"
              target="_blank"
              rel="noopener noreferrer"
              className="text-grape-300 underline hover:text-white"
            >
              Terms of Service
            </a>{" "}
            and{" "}
            <a
              href="/privacy"
              target="_blank"
              rel="noopener noreferrer"
              className="text-grape-300 underline hover:text-white"
            >
              Privacy Policy
            </a>
            .
          </p>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={saving}
            className="w-full bg-gradient-to-r from-grape-600 to-purple-500 hover:from-grape-500 hover:to-purple-400 disabled:opacity-50 disabled:cursor-not-allowed text-white py-4 rounded-xl font-bold text-lg transition-all"
          >
            {saving
              ? "Joining..."
              : `Join ${currentCommunity?.name || "Community"}`}
          </button>
        </div>
      </div>
    </div>
  );
}
