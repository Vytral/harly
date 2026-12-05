import "server-only";

import { detectDuplicatesWithAI } from "@/lib/ai/surfaces/detect-duplicates";
import type { AiModelConfig } from "@/lib/ai/providers";
import { findDuplicateSuspects } from "@/features/candidates/duplicate-candidates";
import {
  describeReasons,
  type DuplicateReason,
} from "@/features/candidates/duplicate-signals";

export type DuplicateMatch = {
  candidateId: string;
  confidence: "high" | "medium";
  /** Why the records match, in English: for the MCP tool and activity metadata. */
  reason: string;
  /** Deterministic reasons; the UI renders them in the viewer's language. */
  reasons: DuplicateReason[];
  /** The model's explanation, present when the AI confirmed a same-name match. */
  aiReason?: string;
  fullName: string;
  email: string;
};

/**
 * Session-free duplicate detector shared by the manual action and application
 * intake automation. Candidates are always workspace-scoped, pairs marked "not
 * a duplicate" are skipped, and model IDs are checked against the suspect set
 * before anything is returned.
 *
 * A shared email, phone or profile link is returned as high confidence without
 * asking the model. Records that only share a full name are sent to the model,
 * which keeps them only when headline, skills or email give real evidence.
 */
export async function detectCandidateDuplicatesForWorkspace(input: {
  workspaceId: string;
  candidateId: string;
  config: AiModelConfig;
}): Promise<DuplicateMatch[]> {
  const found = await findDuplicateSuspects({
    workspaceId: input.workspaceId,
    candidateId: input.candidateId,
    limit: 10,
  });
  if (!found || found.suspects.length === 0) return [];
  const { target, suspects } = found;

  const fullName = (candidate: { firstName: string; lastName: string }) =>
    `${candidate.firstName} ${candidate.lastName}`;

  const identityMatches = suspects
    .filter(({ assessment }) => assessment.confidence === "high")
    .map(({ candidate, assessment }): DuplicateMatch => ({
      candidateId: candidate.id,
      confidence: "high",
      reason: `${describeReasons(assessment.reasons)}.`,
      reasons: assessment.reasons,
      fullName: fullName(candidate),
      email: candidate.email,
    }));

  const nameOnly = suspects.filter(({ assessment }) => assessment.confidence === "medium");
  if (nameOnly.length === 0) return identityMatches;

  const skillsOf = (skills: unknown) => (Array.isArray(skills) ? (skills as string[]) : []);
  const result = await detectDuplicatesWithAI(input.config, {
    target: {
      candidateId: target.id,
      fullName: fullName(target),
      email: target.email,
      headline: target.headline,
      skills: skillsOf(target.skills),
    },
    suspects: nameOnly.map(({ candidate }) => ({
      candidateId: candidate.id,
      fullName: fullName(candidate),
      email: candidate.email,
      headline: candidate.headline,
      skills: skillsOf(candidate.skills),
    })),
  });

  const nameOnlyById = new Map(nameOnly.map((suspect) => [suspect.candidate.id, suspect]));
  const confirmed = result.matches.flatMap((match): DuplicateMatch[] => {
    const suspect = nameOnlyById.get(match.candidateId);
    if (!suspect) return [];
    return [
      {
        candidateId: suspect.candidate.id,
        confidence: match.confidence,
        reason: `${describeReasons(suspect.assessment.reasons)}. ${match.reason}`,
        reasons: suspect.assessment.reasons,
        aiReason: match.reason,
        fullName: fullName(suspect.candidate),
        email: suspect.candidate.email,
      },
    ];
  });
  return [...identityMatches, ...confirmed];
}
