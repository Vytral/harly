import { UserAvatar } from "@/components/ui/UserAvatar";
import { RelativeTime } from "@/lib/date-hydration";

import type { CandidateActivityRow } from "./types";

const activityDotStyles: Record<string, string> = {
  "application.created": "bg-status-quiet-ink",
  "stage.changed": "bg-warning-clay",
  "note.added": "bg-primary",
  "candidate.updated": "bg-muted-foreground",
  "file.uploaded": "bg-status-quiet-ink",
  "application.hired": "bg-primary",
  "application.rejected": "bg-destructive",
  "interview.scheduled": "bg-indigo-500",
  "interview.canceled": "bg-destructive",
  "interview.completed": "bg-emerald-500",
  "interview.rescheduled": "bg-amber-500",
};

/** Events the candidate caused themselves when nobody on the team is recorded. */
const CANDIDATE_EVENTS = new Set(["application.created"]);

export function ActivityTimeline({
  activity,
  candidate,
}: {
  activity: CandidateActivityRow[];
  /** Shown as the actor of events the candidate caused (they applied). */
  candidate?: { name: string; avatarUrl?: string | null };
}) {
  return (
    <div className="space-y-1">
      {activity.map((event, index) => {
        const person = event.actorName
          ? { name: event.actorName, image: event.actorImage }
          : candidate && CANDIDATE_EVENTS.has(event.type)
            ? { name: candidate.name, image: candidate.avatarUrl }
            : null;
        return (
        <div key={event.id} className="flex gap-3">
          <div className="flex flex-col items-center">
            <span
              className={`mt-1.5 size-2.5 shrink-0 rounded-full ${
                activityDotStyles[event.type] ?? "bg-muted-foreground"
              }`}
            />
            {index < activity.length - 1 ? (
              <span className="my-1 w-px flex-1 bg-border" />
            ) : null}
          </div>
          <div className="pb-4">
            <p className="text-sm font-medium">{event.label}</p>
            {event.detail ? (
              <p className="mt-0.5 line-clamp-3 text-xs text-soft-ink" title={event.detail}>
                {event.detail}
              </p>
            ) : null}
            <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
              {person ? (
                <>
                  <UserAvatar
                    name={person.name}
                    src={person.image}
                    size="sm"
                    className="size-4 text-[7px]"
                  />
                  <span>{person.name} ·</span>
                </>
              ) : null}
              <RelativeTime value={event.createdAt} />
            </p>
          </div>
        </div>
        );
      })}
    </div>
  );
}
