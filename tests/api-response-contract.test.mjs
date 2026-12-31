import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(
  new URL("../src/types.ts", import.meta.url),
  "utf8",
);
const js = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const { api, ApiError } = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);
const unknownWrite =
  "The request result is unconfirmed. Check before trying again.";
const unavailableRead = "Unable to load data. Try again.";
const html = "<html><title>Synthetic gateway private detail</title></html>";
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function text(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html" },
  });
}
async function withResponses(t, responses, check) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push({ url, opts });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, "unexpected retry");
    return next;
  });
  await check(calls);
}
function expectApiError(status, message) {
  return (error) => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, status);
    assert.equal(error.message, message);
    assert.deepEqual(error.details, {});
    assert.doesNotMatch(error.message, /private detail|Unexpected token/);
    return true;
  };
}

test("unreadable gateway responses preserve the session status without displaying HTML", async (t) => {
  await withResponses(t, [text(html, 401), text(html, 503)], async (calls) => {
    await assert.rejects(
      api("/state"),
      expectApiError(401, "Please sign in to your workspace."),
    );
    await assert.rejects(api("/state"), expectApiError(503, unavailableRead));
    assert.equal(calls.length, 2);
  });
});

for (const [label, response] of [
  ["HTML", text(html)],
  ["null", json(null)],
  ["boolean", json(true)],
  ["string", json("true")],
  ["incorrect media type", text('{"id":42}')],
  [
    "broken JSON",
    new Response("{broken", {
      headers: { "content-type": "application/json" },
    }),
  ],
]) {
  test(`successful HTTP with ${label} is unconfirmed, not successful`, async (t) => {
    await withResponses(t, [response], async (calls) => {
      await assert.rejects(
        api("/contacts", { name: "Synthetic" }, "POST", "fixture-key-123"),
        expectApiError(200, unknownWrite),
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].opts.headers["Idempotency-Key"], "fixture-key-123");
    });
  });
}

test("network ambiguity does not automatically retry writes or leak fetch errors", async (t) => {
  await withResponses(
    t,
    [Error("Synthetic private detail"), Error("Synthetic private detail")],
    async (calls) => {
      await assert.rejects(
        api("/contacts", { name: "Synthetic" }, "POST", "fixture-key-123"),
        expectApiError(0, unknownWrite),
      );
      await assert.rejects(api("/state"), expectApiError(0, unavailableRead));
      assert.equal(calls.length, 2);
    },
  );
});

test("valid structured business errors, IDs, list responses and conflict retries retain their contract", async (t) => {
  const details = {
    error: "This person already exists.",
    duplicate: { id: 42 },
  };
  const conflict = { error: "Another request saved first. Retry." };
  await withResponses(
    t,
    [
      json(details, 409),
      json({ id: 42 }),
      json([{ id: 42 }]),
      json(conflict, 409),
      json({ id: 43 }),
    ],
    async (calls) => {
      await assert.rejects(
        api("/contacts", { name: "Synthetic" }),
        (e) =>
          e instanceof ApiError &&
          e.status === 409 &&
          e.message === details.error &&
          e.details.duplicate.id === 42,
      );
      assert.deepEqual(await api("/contacts", { name: "Synthetic" }), {
        id: 42,
      });
      assert.deepEqual(await api("/contacts"), [{ id: 42 }]);
      assert.deepEqual(
        await api(
          "/contacts",
          { name: "Synthetic" },
          "POST",
          "fixture-key-retry",
        ),
        { id: 43 },
      );
      assert.equal(calls.length, 5);
      assert.equal(
        calls[3].opts.headers["Idempotency-Key"],
        "fixture-key-retry",
      );
      assert.equal(
        calls[4].opts.headers["Idempotency-Key"],
        "fixture-key-retry",
      );
    },
  );
});

for (const [path, receipt] of [
  ["/contacts", {}],
  ["/contacts", { id: "42" }],
  ["/contacts", { id: 0 }],
  ["/opportunities", { id: 42 }],
  ["/opportunities", { id: 42, contact_id: -1 }],
]) {
  test(`intake ${path} refuses an incomplete receipt ${JSON.stringify(receipt)}`, async (t) => {
    await withResponses(t, [json(receipt)], async (calls) => {
      await assert.rejects(
        api(path, { name: "Synthetic" }, "POST", "fixture-key-123"),
        expectApiError(200, unknownWrite),
      );
      assert.equal(calls.length, 1);
    });
  });
}
test("a confirmed opportunity returns both finite positive integer IDs", async (t) => {
  await withResponses(t, [json({ id: 42, contact_id: 43 }, 201)], async () => {
    assert.deepEqual(await api("/opportunities", { name: "Synthetic" }), {
      id: 42,
      contact_id: 43,
    });
  });
});

test("upstream JSON 5xx does not surface internal diagnostic details", async (t) => {
  const internal = {
    error: "Synthetic gateway private detail",
    duplicate: { id: 42 },
  };
  await withResponses(
    t,
    [json(internal, 503), json(internal, 502)],
    async (calls) => {
      await assert.rejects(api("/state"), expectApiError(503, unavailableRead));
      await assert.rejects(
        api("/contacts", { name: "Synthetic" }),
        expectApiError(502, unknownWrite),
      );
      assert.equal(calls.length, 2);
    },
  );
});
