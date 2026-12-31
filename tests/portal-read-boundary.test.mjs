import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
const js = ts.transpileModule(
  readFileSync(
    new URL("../src/portal-read-boundary.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
const { hasPortalSnapshot, portalSafeLink } = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);
const empty = {
  academy: "Synthetic academy",
  name: "Synthetic learner",
  level: "",
  payOnline: false,
  appointments: [],
  groups: [],
  packages: [],
  grades: [],
  certificates: [],
  charges: [],
};
test("an empty complete account is distinct from a missing or malformed snapshot", () => {
  assert.equal(hasPortalSnapshot(empty), true);
  for (const value of [
    null,
    {},
    [],
    { ...empty, name: "" },
    { ...empty, name: 12 },
    { ...empty, groups: null },
    { ...empty, grades: undefined },
    { ...empty, payOnline: "false" },
    {
      ...empty,
      appointments: [
        {
          id: 1,
          title: "Synthetic appointment",
          starts_at: "invalid",
          status: "Scheduled",
        },
      ],
    },
    {
      ...empty,
      charges: [
        {
          id: 1,
          label: "Synthetic",
          balance: 1,
          currency: "???",
          due_date: "2026-01-01",
        },
      ],
    },
  ])
    assert.equal(hasPortalSnapshot(value), false);
});
test("nested actual contract accepts empty attendance and finite synthetic dates", () => {
  const valid = {
    ...empty,
    appointments: [
      {
        id: 1,
        title: "Synthetic consultation",
        starts_at: "2026-01-01T10:00:00Z",
        staff: null,
        location: "",
        meeting_url: "https://example.test/meeting",
        status: "Scheduled",
      },
    ],
    groups: [
      {
        id: 2,
        cohort: "Synthetic cohort",
        program: "Synthetic programme",
        materials: [
          { title: "Synthetic material", url: "https://example.test/material" },
        ],
        sessions: [
          {
            title: "Synthetic class",
            starts_at: "2026-01-01T10:00:00Z",
            room: "",
          },
        ],
        attendance: { present: null, late: null, absent: null, excused: null },
      },
    ],
    packages: [{ title: "Synthetic pack", sessions_total: 4, used: 1 }],
    grades: [
      {
        title: "Synthetic exam",
        cohort: "Synthetic cohort",
        score: 3.5,
        max_score: 5,
        taken_on: "2026-01-01",
      },
    ],
    certificates: [
      {
        code: "ABCDEF012345",
        program: "Synthetic programme",
        cohort: "Synthetic cohort",
        level: "",
      },
    ],
    charges: [],
  };
  assert.equal(hasPortalSnapshot(valid), true);
  assert.equal(
    hasPortalSnapshot({
      ...valid,
      groups: [{ ...valid.groups[0], attendance: { present: "1" } }],
    }),
    false,
  );
});
test("only permitted absolute links are clickable, no credential-bearing or executable URLs", () => {
  assert.equal(
    portalSafeLink("https://example.test/material", true),
    "https://example.test/material",
  );
  assert.equal(
    portalSafeLink("http://example.test/material"),
    "http://example.test/material",
  );
  assert.equal(portalSafeLink("http://example.test/material", true), null);
  for (const s of [
    "javascript:alert(1)",
    "data:text/html,hi",
    "//example.test",
    "https://user:pass@example.test",
    "https://",
    "",
    null,
  ])
    assert.equal(portalSafeLink(s), null);
});
