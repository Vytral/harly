import type { Slot } from "@/lib/slots";
import type { ProfileTab } from "@/features/candidates/profile-tab";
import type { CandidateProfileContext } from "../context";

export type ProfileTabSection = Slot<ProfileTab, CandidateProfileContext>;
export type ProfileSectionProps = { context: CandidateProfileContext };
