"use client";

import { NoteForm } from "@/features/candidates/NoteForm";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function NotesSection({ context }: ProfileSectionProps) {
  const t = useTranslations("candidates.profileTabs");
  const { candidateId, workspaceId, notes, members, currentUserId, canModerateNotes } = context;

  return (
    /* Notes always on top so the form is reachable without scrolling */
    <div>
      <h3 className="mb-3 text-small font-semibold text-near-ink">
        {t("notesAndComments")}
      </h3>
      <NoteForm
        candidateId={candidateId}
        workspaceId={workspaceId}
        initialNotes={notes}
        members={members}
        currentUserId={currentUserId}
        canModerateNotes={canModerateNotes}
      />
    </div>
  );
}

export const notesSection: ProfileTabSection = {
  id: "notes",
  region: "activity",
  order: 10,
  Component: NotesSection,
};
