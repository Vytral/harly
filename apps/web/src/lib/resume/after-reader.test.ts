import { describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ text: "" }));
const answer = vi.hoisted(() => ({ value: {} as unknown }));

vi.mock("@harly/db", () => ({ db: {} }));
vi.mock("@/lib/reader/run", async (load) => ({ ...(await load<object>()), readInReader: async () => read.text }));
vi.mock("@/lib/storage", () => ({ storage: { read: async () => Buffer.from("%PDF-1.7\n") } }));
vi.mock("@/lib/storage-validation", async (load) => ({ ...(await load<object>()), isWorkspaceStorageKey: () => true }));
vi.mock("@/lib/resume/storage-key", () => ({ resumeKeyFromUrl: () => "key" }));
vi.mock("@/lib/ai/config", () => ({ getWorkspaceAiConfig: async () => null }));
vi.mock("@/lib/ai/registry", () => ({ getModel: () => ({}) }));
vi.mock("@/lib/ai/usage", () => ({ recordAiUsage: () => {} }));
vi.mock("@/lib/ai/generate", () => ({ generateText: async () => ({ output: answer.value, usage: {} }) }));

import { parseCandidateFileDetails } from "@/features/candidates/resume-details";
import { buildCandidateAiContext } from "@/lib/ai/candidate-context";
import { generateInterviewBriefWithAI } from "@/lib/ai/surfaces/generate-interview-brief";
import { parseResumeStructured, parseResumeWithAI } from "@/lib/ai/surfaces/parse-resume";
import { scoreCandidateWithAI } from "@/lib/ai/surfaces/score-candidate";
import { evaluateCandidateWithRules } from "@/lib/evaluation/rules";
import { resolveResumeDocument } from "@/lib/resume/extract-document";
import { MAX_EXTRACTED_CHARS } from "@/lib/resume/extract-text";

const job = {
  title: "Senior Software Engineer",
  description: "<p>Build web applications with React and PostgreSQL. 5 years of experience.</p>",
  requirements: "<ul><li>Python</li><li>English</li><li>Bachelor degree in Computer Science</li></ul>",
  sector: "Technology",
  experienceLevel: "senior",
  education: "Bachelor",
  keywords: ["React", "C++", "Node.js", "machine learning"],
  evaluationMode: "balanced" as const,
};
const identity = { firstName: "Ada", lastName: "Lovelace", fullName: "Ada Lovelace" };
const ai = { provider: "anthropic", modelId: "m", apiKey: "k", resumeAnonymization: true } as never;

/**
 * Everything Harly does with the text the reader returns, in one go: reading
 * the details, the document, the rules evaluation and each AI surface.
 */
async function afterTheReader() {
  const details = await parseCandidateFileDetails({
    workspaceId: "w",
    fileUrl: "u",
    fileName: "cv.pdf",
    fileType: "application/pdf",
    fileSize: 9,
    identity,
  });
  const resolved = await resolveResumeDocument({ buffer: Buffer.from("%PDF-1.7\n"), fileName: "cv.pdf" });
  const resumeText = resolved.text;
  const candidate = {
    fullName: identity.fullName,
    headline: null,
    location: null,
    resumeText,
    answers: [],
    skills: details.skills,
    experienceYears: details.experienceYears,
  };
  buildCandidateAiContext({ ...identity, resumeText }, { anonymize: true });
  evaluateCandidateWithRules({ job, candidate, referenceDate: "2026-01-01", sourceDocument: resolved.document } as never);

  answer.value = {
    score: 80,
    recommendation: "yes",
    summary: "s",
    strengths: [],
    gaps: [],
    criteria: [{ label: "React", score: 80, evidence: read.text.slice(0, 2_000) }],
  };
  await scoreCandidateWithAI(ai, { job, candidate } as never);
  answer.value = { summary: "s", keyAreasToProbe: [], suggestedQuestions: [], redFlags: [] };
  await generateInterviewBriefWithAI(ai, {
    candidate,
    job: { title: "t", description: "d", requirements: null, keywords: [] },
    interview: { type: "t", scheduledAt: new Date(0), interviewerName: null, durationMins: 30, notes: null },
  } as never);
  answer.value = { summary: "s", skills: [], experienceYears: null, experience: [], education: [] };
  await parseResumeStructured(ai, read.text, { workspaceId: "w", identity });
  answer.value = { skills: [] };
  await parseResumeWithAI({ ...(ai as object), resumeAnonymization: false } as never, read.text, job.keywords, {
    workspaceId: "w",
  });
}

/** As much text as is kept, shaped to be hard on whatever scans it. */
const fill = (unit: string, tail = "") =>
  unit.repeat(Math.ceil(MAX_EXTRACTED_CHARS / unit.length)).slice(0, MAX_EXTRACTED_CHARS - tail.length) + tail;
const lead = "Summary of the experience of the candidate in engineering work. ";

describe("the work on a resume's text after it is read", () => {
  it.each([
    ["one unbroken word", fill("a", "1")],
    ["dotted words", lead + fill("a.")],
    ["at signs", lead + fill("a@")],
    ["digits and spaces", fill("1 ", "@")],
    ["digits and dashes", fill("1-")],
    ["the candidate's name", fill("ada lovelace ")],
    ["dates", fill("2019 - 2020 \n")],
    ["role lines", fill("Engineer | Acme | 2019 - Present\n")],
    ["bullets", fill("- a\n")],
    ["a list of skills", fill("React, ", "@")],
    ["written-out addresses", fill("a [at] ")],
  ])("stays quick on %s", { timeout: 60_000 }, async (_, text) => {
    read.text = text;
    const started = performance.now();
    await afterTheReader();
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
