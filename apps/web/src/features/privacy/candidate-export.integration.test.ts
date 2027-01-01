import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activityEvents,
  applications,
  candidateFiles,
  candidates,
  candidateTags,
  db,
  dsarRequests,
  invitation,
  mailboxes,
  mailAttachments,
  mailMessages,
  mailThreads,
  signatureEnvelopes,
  signatureRecipients,
  user,
  workspaceSettings,
} from "@harly/db";

import { createPipelineFixture, runPipelineIntegration, type PipelineFixture } from "@/test-support/pipeline-fixture";

vi.mock("server-only", () => ({}));

import { buildCandidateDataExport, candidateExportCsv } from "./candidate-export";

/** In everything that belongs to the team only; the copy must not hold it anywhere. */
const INTERNAL = "INTERNAL";

type Mail = {
  direction: "inbound" | "outbound";
  from: string;
  to: string[];
  text: string;
  messageId?: string;
  attachment?: string;
};

describe.skipIf(!runPipelineIntegration)("what a candidate's own data download holds", () => {
  let fx: PipelineFixture;
  let candidateId: string;
  let applicationId: string;
  let theirs: string;

  beforeAll(async () => {
    fx = await createPipelineFixture();
    ({ candidateId, applicationId } = await fx.addApplication({ stageId: fx.stages.applied!.id }));
    const [candidate] = await db.select().from(candidates).where(eq(candidates.id, candidateId));
    theirs = candidate!.email;
    await db
      .update(applications)
      .set({ snapshot: { email: "before@example.test", resumeUrl: "/uploads/resume-added-by-recruiter" } })
      .where(eq(applications.id, applicationId));

    const [thread] = await db
      .insert(mailThreads)
      .values({
        workspaceId: fx.workspaceId,
        candidateId,
        applicationId,
        source: "provider",
        subject: "Interview",
        normalizedSubject: "interview",
        participantEmail: theirs,
        lastMessageAt: new Date(),
      })
      .returning();
    const mails: Mail[] = [
      { direction: "inbound", from: `Casey <${theirs.toUpperCase()}>`, to: ["team@example.test"], text: "I can come on Monday" },
      { direction: "inbound", from: "before@example.test", to: ["team@example.test"], text: "From my old address" },
      { direction: "outbound", from: "team@example.test", to: [`Casey <${theirs}>`], text: "See you on Monday" },
      // A recruiter writes to them from an own mailbox, with the shared inbox in copy.
      { direction: "inbound", from: "recruiter@example.test", to: [`Casey <${theirs}>`], text: "I look forward to meeting you" },
      // A colleague answers a forwarded message, and the team writes to each other in the same thread.
      { direction: "inbound", from: `${INTERNAL}-colleague@example.test`, to: ["team@example.test"], text: `${INTERNAL} not convinced`, attachment: `${INTERNAL}-notes.pdf` },
      { direction: "outbound", from: "team@example.test", to: [`${INTERNAL}-lead@example.test`], text: `${INTERNAL} what do you think?`, attachment: `${INTERNAL}-comparison.xlsx` },
      // Mentions the candidate's address without being for them.
      { direction: "outbound", from: "team@example.test", to: [`${INTERNAL}.${theirs}`], text: `${INTERNAL} about ${theirs}` },
    ];
    for (const mail of mails) {
      const [message] = await db
        .insert(mailMessages)
        .values({
          workspaceId: fx.workspaceId,
          threadId: thread!.id,
          candidateId,
          applicationId,
          direction: mail.direction,
          fromEmail: mail.from,
          toEmails: mail.to,
          subject: mail.text.startsWith(INTERNAL) ? `${INTERNAL} subject` : "Interview",
          textBody: mail.text,
          messageId: `<${randomUUID()}@example.test>`,
          receivedAt: new Date("2026-06-01T10:00:00Z"),
        })
        .returning();
      if (mail.attachment) {
        await db.insert(mailAttachments).values({
          workspaceId: fx.workspaceId,
          messageId: message!.id,
          filename: mail.attachment,
          contentType: "application/pdf",
          size: 10,
          storageKey: `${INTERNAL}/key`,
        });
      }
    }

    await db.insert(candidateTags).values({ workspaceId: fx.workspaceId, candidateId, label: `${INTERNAL} not a fit` });
    await db.insert(workspaceSettings).values({
      organizationId: fx.workspaceId,
      emailFrom: "Acme <careers@acme-hiring.test>",
      emailInboundReplyDomain: "replies.acme-hiring.test",
    });
    await db.insert(mailboxes).values({
      workspaceId: fx.workspaceId,
      address: "talent@acme-inbox.test",
      imapHost: "h", imapPort: 993, imapUser: "u", imapPasswordCiphertext: "c", imapPasswordIv: "i", imapPasswordTag: "t",
      smtpHost: "h", smtpPort: 587, smtpUser: "u", smtpPasswordCiphertext: "c", smtpPasswordIv: "i", smtpPasswordTag: "t",
    });

    const file = (fileName: string, fileUrl: string, uploadedById: string | null) => ({
      workspaceId: fx.workspaceId,
      candidateId,
      fileName,
      fileUrl,
      fileType: "application/pdf",
      fileSize: 10,
      parsedSummary: fileName,
      uploadedById,
    });
    await db.insert(candidateFiles).values([
      file("my-resume.pdf", "/uploads/own", null),
      file("resume-by-hand.pdf", "/uploads/resume-added-by-recruiter", fx.userId),
      file(`${INTERNAL}-reference-check.pdf`, `/uploads/${INTERNAL}`, fx.userId),
    ]);
  });
  afterAll(async () => fx?.cleanup());

  const build = async () => (await buildCandidateDataExport({ candidateId, workspaceId: fx.workspaceId }))!;

  it("holds the mail they wrote and the mail sent to them", async () => {
    const { messages } = (await build()) as { messages: { textBody: string }[] };
    expect(messages.map((message) => message.textBody).sort()).toEqual([
      "From my old address",
      "I can come on Monday",
      "I look forward to meeting you",
      "See you on Monday",
    ]);
  });

  it("holds nothing the team wrote for itself: tags, and the text, addresses, subject or attachments of its mail", async () => {
    const data = await build();
    expect(JSON.stringify(data)).not.toContain(INTERNAL);
    expect(candidateExportCsv(data)).not.toContain(INTERNAL);
    expect(data).not.toHaveProperty("tags");
    // Their existence is not hidden.
    expect(data).toMatchObject({ messagesNotIncluded: 3, filesNotIncluded: 1 });
  });

  it("holds their resume, also when a recruiter added it, and no private column", async () => {
    const data = (await build()) as { files: Record<string, unknown>[]; messages: Record<string, unknown>[] };
    expect(data.files.map((file) => file.fileName).sort()).toEqual(["my-resume.pdf", "resume-by-hand.pdf"]);
    expect(JSON.stringify(data)).not.toContain(fx.userId);
    expect(Object.keys(data.files[0]!)).not.toEqual(expect.arrayContaining(["fileUrl"]));
    expect(Object.keys(data.messages[0]!).sort()).toEqual(["direction", "fromEmail", "receivedAt", "subject", "textBody", "toEmails"]);
  });

  it("holds mail of an earlier address Harly has on record: one they signed with or downloaded from", async () => {
    const person = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const [envelope] = await db
      .insert(signatureEnvelopes)
      .values({ workspaceId: fx.workspaceId, provider: "native", providerEnvelopeId: randomUUID(), status: "completed" })
      .returning();
    await db.insert(signatureRecipients).values({
      workspaceId: fx.workspaceId,
      envelopeId: envelope!.id,
      providerRecipientId: "1",
      email: "signed-with@example.test",
      name: "Casey",
      clientUserId: person.candidateId,
    });
    // A teammate's address, however it got here, is never taken for theirs.
    const [teammate] = await db.select({ email: user.email }).from(user).where(eq(user.id, fx.userId));
    await db.insert(signatureRecipients).values({
      workspaceId: fx.workspaceId,
      envelopeId: envelope!.id,
      providerRecipientId: "2",
      email: teammate!.email,
      name: "Teammate",
      clientUserId: person.candidateId,
    });
    await db.insert(activityEvents).values({
      workspaceId: fx.workspaceId,
      entityType: "candidate",
      entityId: person.candidateId,
      type: "candidate.email_changed",
      metadata: { previousEmail: "changed-from@example.test", newEmail: "changed-to@example.test" },
    });
    await db.insert(dsarRequests).values([
      { workspaceId: fx.workspaceId, candidateId: person.candidateId, type: "export", status: "completed", requestedBy: "signed-in-with@example.test", processedBy: "candidate-self-service" },
      // Filed by the team: not an address of theirs.
      { workspaceId: fx.workspaceId, candidateId: person.candidateId, type: "export", status: "completed", requestedBy: `${INTERNAL}-staff@example.test`, processedBy: fx.userId },
    ]);
    const [thread] = await db
      .insert(mailThreads)
      .values({ workspaceId: fx.workspaceId, candidateId: person.candidateId, source: "provider", subject: "Old", normalizedSubject: "old", participantEmail: "signed-with@example.test", lastMessageAt: new Date() })
      .returning();
    const mail = (fromEmail: string, textBody: string) => ({
      workspaceId: fx.workspaceId,
      threadId: thread!.id,
      candidateId: person.candidateId,
      direction: "inbound" as const,
      fromEmail,
      toEmails: ["team@example.test"],
      subject: "Old",
      textBody,
      messageId: `<${randomUUID()}@example.test>`,
      receivedAt: new Date(),
    });
    await db.insert(mailMessages).values([
      mail("signed-with@example.test", "one"),
      mail("signed-in-with@example.test", "two"),
      mail(`${INTERNAL}-staff@example.test`, `${INTERNAL} three`),
      mail(teammate!.email, `${INTERNAL} four`),
      mail("changed-from@example.test", "five"),
    ]);

    const data = (await buildCandidateDataExport({ candidateId: person.candidateId, workspaceId: fx.workspaceId }))!;

    expect((data.messages as { textBody: string }[]).map((message) => message.textBody).sort()).toEqual(["five", "one", "two"]);
    expect(data.messagesNotIncluded).toBe(2);
  });

  it("leaves out a resume the team uploaded for a person without any application", async () => {
    const [person] = await db
      .insert(candidates)
      .values({ workspaceId: fx.workspaceId, firstName: "No", lastName: "Application", email: `${randomUUID()}@example.test` })
      .returning();
    await db.insert(candidateFiles).values({
      workspaceId: fx.workspaceId,
      candidateId: person!.id,
      fileName: "resume.pdf",
      fileUrl: "/uploads/by-the-team",
      fileType: "application/pdf",
      fileSize: 10,
      uploadedById: fx.userId,
    });

    const data = (await buildCandidateDataExport({ candidateId: person!.id, workspaceId: fx.workspaceId }))!;

    expect(data).toMatchObject({ files: [], filesNotIncluded: 1 });
  });

  it("leaves out what a teammate attached, also after their account is gone", async () => {
    const id = `gone-${randomUUID()}`;
    await db.insert(user).values({ id, name: "Gone", email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    const person = await fx.addApplication({ stageId: fx.stages.applied!.id });
    const file = (fileName: string, uploadedById: string | null) => ({
      workspaceId: fx.workspaceId,
      candidateId: person.candidateId,
      fileName,
      fileUrl: `/uploads/${person.candidateId}/${fileName}`,
      fileType: "application/pdf",
      fileSize: 10,
      uploadedById,
    });
    const attached = file(`${INTERNAL}-reference.pdf`, id);
    await db.insert(candidateFiles).values([file("sent-by-them.pdf", null), attached]);
    const activity = { workspaceId: fx.workspaceId, entityType: "candidate" as const, entityId: person.candidateId, type: "file.uploaded" };
    await db.insert(activityEvents).values([
      { ...activity, actorId: id, metadata: { fileName: attached.fileName, fileUrl: attached.fileUrl } },
      { ...activity, actorId: null, metadata: { fileName: "sent-by-them.pdf", fileUrl: `/uploads/${person.candidateId}/sent-by-them.pdf`, via: "candidate" } },
    ]);
    await db.delete(user).where(eq(user.id, id));

    const data = (await buildCandidateDataExport({ candidateId: person.candidateId, workspaceId: fx.workspaceId }))!;

    expect((data.files as { fileName: string }[]).map((row) => row.fileName)).toEqual(["sent-by-them.pdf"]);
    expect(data.filesNotIncluded).toBe(1);
  });

  describe("an address that is the team's", () => {
    async function addMail(candidateId: string, mails: Array<{ from: string; to: string; text: string; messageId?: string }>) {
      const [thread] = await db
        .insert(mailThreads)
        .values({ workspaceId: fx.workspaceId, candidateId, source: "provider", subject: "Mail", normalizedSubject: "mail", participantEmail: "p@example.test", lastMessageAt: new Date() })
        .returning();
      await db.insert(mailMessages).values(
        mails.map((mail) => ({
          workspaceId: fx.workspaceId,
          threadId: thread!.id,
          candidateId,
          direction: mail.from.startsWith("out:") ? ("outbound" as const) : ("inbound" as const),
          fromEmail: mail.from.replace("out:", ""),
          toEmails: [mail.to],
          subject: "Mail",
          textBody: mail.text,
          messageId: mail.messageId ?? `<${randomUUID()}@example.test>`,
          receivedAt: new Date(),
        })),
      );
    }

    const texts = async (candidateId: string) => {
      const data = (await buildCandidateDataExport({ candidateId, workspaceId: fx.workspaceId }))!;
      return (data.messages as { textBody: string }[]).map((message) => message.textBody).sort();
    };

    it.each([
      ["a teammate", async () => (await db.select({ email: user.email }).from(user).where(eq(user.id, fx.userId)))[0]!.email],
      ["a former member", async () => {
        const id = `former-${randomUUID()}`;
        await db.insert(user).values({ id, name: "Former", email: `${id}@example.test`, createdAt: new Date(), updatedAt: new Date() });
        return `${id}@example.test`;
      }],
      ["somebody invited to the team", async () => {
        const email = `invited-${randomUUID()}@example.test`;
        await db.insert(invitation).values({ id: randomUUID(), organizationId: fx.workspaceId, email, inviterId: fx.userId, expiresAt: new Date() });
        return email;
      }],
      ["the address mail is sent from", async () => "careers@acme-hiring.test"],
      ["the shared inbox", async () => "talent@acme-inbox.test"],
      ["a reply address", async () => "reply+abc123@replies.acme-hiring.test"],
      ["a colleague at the company's domain without an account", async () => "no-account@acme-hiring.test"],
    ])("takes no mail of an application address that is %s", async (_label, address) => {
      const internal = await address();
      const person = await fx.addApplication({ stageId: fx.stages.applied!.id });
      const [candidate] = await db.select({ email: candidates.email }).from(candidates).where(eq(candidates.id, person.candidateId));
      await db.update(applications).set({ snapshot: { email: internal.toUpperCase() } }).where(eq(applications.id, person.applicationId));
      await addMail(person.candidateId, [
        { from: internal, to: "boss@example.test", text: `${INTERNAL} from them` },
        { from: "out:boss@example.test", to: internal, text: `${INTERNAL} to them` },
        { from: candidate!.email, to: "team@example.test", text: "from the profile address" },
      ]);

      expect(await texts(person.candidateId)).toEqual(["from the profile address"]);
    });

    it("takes only what was written in Harly when the profile address is the team's, as for an internal applicant", async () => {
      const id = `internal-${randomUUID()}`;
      const email = `${id}@example.test`;
      await db.insert(user).values({ id, name: "Internal", email, createdAt: new Date(), updatedAt: new Date() });
      const person = await fx.addApplication({ stageId: fx.stages.applied!.id });
      await db.update(candidates).set({ email }).where(eq(candidates.id, person.candidateId));
      // An older address of theirs does not reopen it.
      await db.update(applications).set({ snapshot: { email: "personal-old@example.test" } }).where(eq(applications.id, person.applicationId));
      await addMail(person.candidateId, [
        { from: email, to: "boss@example.test", text: `${INTERNAL} to the boss` },
        { from: "out:boss@example.test", to: email, text: `${INTERNAL} between teammates` },
        { from: "out:boss@example.test", to: email, text: "through the portal", messageId: `<portal-reply.${randomUUID()}@example.test>` },
        { from: "personal-old@example.test", to: "team@example.test", text: "from the old personal address" },
      ]);

      expect(await texts(person.candidateId)).toEqual(["from the old personal address", "through the portal"]);
    });
  });
});
