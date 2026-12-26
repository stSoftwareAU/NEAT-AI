export interface DocsOnlyStep {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
interface Job {
  steps?: DocsOnlyStep[];
}
const condition = "steps.changes.outputs.docs_only != 'true'";

export function checkDocsOnlySteps(job: Job): string[] {
  const steps = job.steps ?? [];
  const problems: string[] = [];
  if (steps[0]?.with?.["fetch-depth"] !== 0) {
    problems.push("checkout needs full history");
  }
  const detector = steps[1];
  if (
    detector?.id !== "changes" ||
    detector.run?.trim() !== "bash scripts/ci-docs-only.sh" ||
    detector.if !== undefined
  ) {
    problems.push("detector must run immediately after checkout");
  }
  const expected = {
    CI_EVENT_NAME: "${{ github.event_name }}",
    PR_BASE_SHA: "${{ github.event.pull_request.base.sha }}",
    PR_HEAD_SHA: "${{ github.event.pull_request.head.sha }}",
  };
  for (const [key, value] of Object.entries(expected)) {
    if (detector?.env?.[key] !== value) problems.push(`detector needs ${key}`);
  }
  if (steps.length < 3 || steps.slice(2).some((s) => s.if !== condition)) {
    problems.push("heavy steps must use the fail-safe docs_only condition");
  }
  return problems;
}

type BreakCase = [string, (job: Job) => void, string];
export const docsOnlyBreakCases: BreakCase[] = [
  ["shallow checkout", (j) => {
    j.steps![0].with!["fetch-depth"] = 1;
  }, "full history"],
  ["late detector", (j) => {
    [j.steps![1], j.steps![2]] = [j.steps![2], j.steps![1]];
  }, "immediately"],
  ["missing detector", (j) => {
    j.steps!.splice(1, 1);
  }, "detector"],
  ["conditional detector", (j) => {
    j.steps![1].if = "false";
  }, "immediately"],
  ["wrong script", (j) => {
    j.steps![1].run = "echo docs_only=true";
  }, "detector"],
  ...["CI_EVENT_NAME", "PR_BASE_SHA", "PR_HEAD_SHA"].map((key): BreakCase => [
    `missing ${key}`,
    (j) => {
      delete j.steps![1].env![key];
    },
    key,
  ]),
  ["ungated setup", (j) => {
    delete j.steps![2].if;
  }, "heavy steps"],
  ["unsafe condition", (j) => {
    j.steps![2].if = "steps.changes.outputs.docs_only == 'false'";
  }, "fail-safe"],
  ["ungated tests", (j) => {
    delete j.steps![j.steps!.length - 1].if;
  }, "heavy steps"],
];
