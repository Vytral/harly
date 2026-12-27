"use client";

import { Mail } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConversationThread } from "@/features/candidates/candidate-profile/ConversationThread";
import { EmptySection } from "@/features/candidates/candidate-profile/shared";
import { EmailDrawer } from "@/features/candidates/EmailDrawer";
import { useTranslations } from "next-intl";

import type { ProfileSectionProps, ProfileTabSection } from "./types";

function CommunicationSection({ context }: ProfileSectionProps) {
  const t = useTranslations("candidates.profileTabs");
  const { candidateId, workspaceId, candidateEmail, candidateName, candidateAvatarUrl, emailTemplates, emailTemplateValues, aiConfigured, messages, conversations, composerTemplates } = context;

  return (
    <>
      <div className="flex justify-end">
        <EmailDrawer
          candidateId={candidateId}
          workspaceId={workspaceId}
          email={candidateEmail}
          name={candidateName}
          avatarUrl={candidateAvatarUrl}
          templates={emailTemplates}
          templateValues={emailTemplateValues}
          aiConfigured={aiConfigured}
          trigger={
            <Button size="sm" variant="outline">
              {t("newMessage")}
            </Button>
          }
        />
      </div>
      {messages.length === 0 ? (
        <EmptySection
          icon={Mail}
          title={t("noMessages", { name: candidateName.split(" ")[0] })}
          description={t("noMessagesDescription")}
        />
      ) : (
        <div className="space-y-4 duration-300 animate-in fade-in slide-in-from-bottom-1">
          {conversations.map((conversation) => (
            <ConversationThread
              key={conversation[0]!.threadId ?? `legacy:${conversation[0]!.id}`}
              conversation={conversation}
              candidateName={candidateName}
              candidateAvatarUrl={candidateAvatarUrl}
              candidateEmail={candidateEmail}
              aiConfigured={aiConfigured}
              templates={composerTemplates}
            />
          ))}
        </div>
      )}
    </>
  );
}

export const communicationSection: ProfileTabSection = {
  id: "conversations",
  region: "communication",
  order: 10,
  Component: CommunicationSection,
};
