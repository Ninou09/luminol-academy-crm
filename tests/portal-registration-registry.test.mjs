import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Fresh in-memory CRM; explicit synthetic-only environment, never inherit keys.
async function start(t, configured = true, options = {}) {
  const password = options.password || randomBytes(24).toString("base64url");
  const intake = randomBytes(32).toString("hex");
  const token =
    options.registrationToken ??
    (options.reuseIntake ? intake : randomBytes(32).toString("hex"));
  const statusToken = randomBytes(32).toString("hex");
  const ownerEmail = "registry-owner@example.test";
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CRM_DB: options.database || ":memory:",
      VERCEL: "0",
      SEED_SAMPLE_DATA: "0",
      ADMIN_EMAIL: ownerEmail,
      ADMIN_PASSWORD: password,
      PORT: "0",
      N8N_INTAKE_TOKEN: intake,
      PORTAL_ENQUIRY_STATUS_TOKEN: statusToken,
      PORTAL_REGISTRATION_TOKEN: token,
      ...(configured ? { CRM_OWNER_USER_ID: options.ownerId || "1" } : {}),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
      try {
        await exited;
      } finally {
        clearTimeout(kill);
      }
    }
  }
  t.after(stop);
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("CRM startup timeout")),
      15000,
    );
    lines.on("line", (line) => {
      const match = line.match(
        /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
      );
      if (match) {
        clearTimeout(timeout);
        resolve(match[1]);
      }
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", () => {
      clearTimeout(timeout);
      reject(new Error("CRM exited before ready"));
    });
  });
  async function request(
    path,
    {
      body,
      method = body === undefined ? "GET" : "POST",
      cookie,
      bearer,
      originHeader,
      binary = false,
    } = {},
  ) {
    const res = await fetch(origin + path, {
      method,
      headers: {
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            }),
        ...(cookie ? { cookie } : {}),
        ...(bearer ? { authorization: "Bearer " + bearer } : {}),
        ...(originHeader ? { origin: originHeader } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    return {
      status: res.status,
      data:
        binary && res.ok
          ? Buffer.from(await res.arrayBuffer())
          : await res.json(),
      headers: res.headers,
    };
  }
  async function login(email) {
    const res = await request("/api/login", { body: { email, password } });
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie").split(";")[0];
  }
  return {
    request,
    login,
    owner: await login(ownerEmail),
    password,
    token,
    intake,
    statusToken,
    stop,
  };
}
const route = "/api/integrations/portal/registrations";
const ownerRoute = "/api/owner/student-registrations";
const emptyRegistrationCounts = {
  received: 0,
  reviewed_unassociated: 0,
  associated: 0,
  association_removed: 0,
};
const newRegistrationCounts = { ...emptyRegistrationCounts, received: 1 };

const learner = (letter) => "c" + letter.repeat(24);
const event = (
  id,
  deletion = false,
  at = deletion ? "2026-12-27T12:31:00.000Z" : "2026-12-27T12:30:00.000Z",
) => ({
  contract_version: 1,
  external_id: `website:registration${deletion ? "-deleted" : ""}:${id}`,
  learner_id: id,
  event: deletion ? "VERIFIED_STUDENT_DELETED" : "VERIFIED_STUDENT_REGISTERED",
  verified_at: at,
  scope: "ACCOUNT_ADMINISTRATION_ONLY",
});

test(
  "owner registry fails closed without an explicit immutable owner binding",
  { timeout: 30000 },
  async (t) => {
    const { request, owner, token } = await start(t, false);
    assert.equal(
      (await request(route, { body: event(learner("a")), bearer: token }))
        .status,
      503,
    );
    assert.equal((await request(ownerRoute, { cookie: owner })).status, 403);
    assert.equal(
      (await request("/api/state", { cookie: owner })).data.permissions
        .ownerRegistry,
      false,
    );
  },
);

test(
  "actual CRM HTTP registry is owner-only, strict, idempotent and terminal on deletion",
  { timeout: 60000 },
  async (t) => {
    const { request, login, owner, password, token, intake, statusToken } =
      await start(t);
    const a = learner("a"),
      b = learner("b"),
      c = learner("c");
    const received = (body, bearer = token) => request(route, { body, bearer });
    const list = (cookie) => request(ownerRoute, { cookie });
    const review = (id, cookie = owner) =>
      request(`${ownerRoute}/${id}/review`, { cookie, body: {} });
    assert.equal((await request(route, { body: event(a) })).status, 401);
    for (const other of [intake, statusToken])
      assert.equal((await received(event(a), other)).status, 401);
    for (const invalid of [
      { ...event(a), email: "person@example.test" },
      { ...event(a), learner_id: "user_clerk" },
      { ...event(a), external_id: "website:registration:" + b },
      { ...event(a), verified_at: "2026-02-31T12:00:00.000Z" },
      { ...event(a), scope: "MARKETING" },
    ])
      assert.equal((await received(invalid)).status, 400);
    assert.equal(
      (
        await request(route, {
          body: event(a),
          bearer: token,
          originHeader: "https://foreign.example",
        })
      ).status,
      403,
    );
    const first = await received(event(a));
    assert.equal(first.status, 200);
    assert.equal(first.data.status, "NEW");
    assert.equal(first.data.replayed, false);
    assert.equal(first.headers.get("cache-control"), "no-store");
    const dup = await received(event(a));
    assert.equal(dup.data.replayed, true);
    assert.equal(
      (await received({ ...event(a), verified_at: "2026-12-27T12:31:00.000Z" }))
        .status,
      409,
    );
    assert.equal((await list()).status, 401);
    const state = (await request("/api/state", { cookie: owner })).data;
    assert.equal(state.permissions.ownerRegistry, true);
    assert.equal(state.contacts.length, 0);
    assert.equal(state.enrollments.length, 0);
    assert.equal(state.users.length, 1);
    assert.deepEqual((await list(owner)).data, {
      pending: 1,
      registration_counts: newRegistrationCounts,
      intake_configured: true,
      records: [
        {
          learner_id: a,
          registered_at: event(a).verified_at,
          reviewed_at: null,
        },
      ],
    });
    const exactLookup = (id, cookie = owner) =>
      request(`${ownerRoute}?learner_id=${encodeURIComponent(id)}`, { cookie });
    const exact = await exactLookup(a);
    assert.equal(exact.status, 200);
    assert.equal(exact.headers.get("cache-control"), "no-store");
    assert.deepEqual(exact.data, (await list(owner)).data);
    assert.deepEqual((await exactLookup(b)).data, {
      pending: 1,
      registration_counts: newRegistrationCounts,
      intake_configured: true,
      records: [],
    });
    for (const query of [
      "learner_id=",
      "learner_id=bad",
      "learner_id=" + a + "%0A",
      "learner_id=" + a + "&learner_id=" + a,
      "learner_id%5Bref%5D=" + a,
      "learner_id=" + a + "&name=fixture",
      "name=fixture",
    ]) {
      const invalid = await request(`${ownerRoute}?${query}`, {
        cookie: owner,
      });
      assert.equal(invalid.status, 400, query);
      assert.equal(invalid.data.records, undefined);
    }
    assert.equal((await request(`${ownerRoute}?learner_id=${a}`)).status, 401);
    for (const role of ["admin", "manager", "admissions", "instructor"]) {
      const email = `registry-${role}@example.test`;
      assert.equal(
        (
          await request("/api/users", {
            cookie: owner,
            body: { name: role, email, role, password },
          })
        ).status,
        200,
      );
      const cookie = await login(email);
      const s = await request("/api/state", { cookie });
      assert.equal(s.data.permissions.ownerRegistry, false);
      assert.equal(s.data.portalStudentRegistrations, undefined);
      assert.equal((await list(cookie)).status, 403);
      for (const id of [a, "bad"]) {
        const denied = await exactLookup(id, cookie);
        assert.equal(denied.status, 403);
        assert.equal(denied.data.records, undefined);
        assert.equal(denied.data.intake_configured, undefined);
        assert.equal(denied.data.registration_counts, undefined);
      }
      assert.equal((await review(a, cookie)).status, 403);
      if (role === "admin") {
        for (const [path, body, method] of [
          ["/api/users/1/role", { role: "manager" }, "PATCH"],
          ["/api/users/1", { email: "takeover@example.test" }, "PATCH"],
          ["/api/users/1/password", { password }, "POST"],
          ["/api/users/1/2fa/reset", {}, "POST"],
          ["/api/users/1/access", { rights: {} }, "PATCH"],
          ["/api/admin/clean-start", { confirm: "DELETE" }, "POST"],
          [
            "/api/admin/import-workbook",
            { mode: "replace", confirm: "IMPORT", sheets: { Contacts: [] } },
            "POST",
          ],
        ])
          assert.equal(
            (await request(path, { cookie, body, method })).status,
            403,
            path,
          );
        assert.equal(
          (await request("/api/admin/backup", { cookie })).status,
          403,
        );
      }
    }
    const marked = await review(a);
    assert.equal(marked.status, 200);
    assert.ok(marked.data.record.reviewed_at);
    assert.deepEqual((await review(a)).data, marked.data);
    assert.equal((await list(owner)).data.pending, 0);
    assert.deepEqual((await list(owner)).data.registration_counts, {
      received: 1,
      reviewed_unassociated: 1,
      associated: 0,
      association_removed: 0,
    });

    assert.equal((await received(event(a, true))).data.status, "DELETED");
    assert.equal((await review(a)).status, 404);
    assert.equal((await received(event(a))).data.status, "DELETED");
    assert.equal((await received(event(b, true))).data.status, "DELETED");
    assert.equal((await received(event(b))).data.status, "DELETED");
    assert.equal((await received(event(b, true))).data.replayed, true);
    assert.deepEqual((await list(owner)).data, {
      pending: 0,
      registration_counts: emptyRegistrationCounts,
      intake_configured: true,
      records: [],
    });
    for (const id of [a, b]) {
      const removed = await exactLookup(id);
      assert.equal(removed.status, 200);
      assert.deepEqual(removed.data, {
        pending: 0,
        registration_counts: emptyRegistrationCounts,
        intake_configured: true,
        records: [],
      });
    }
    assert.equal((await received(event(c))).data.status, "NEW");
    assert.equal((await list(owner)).data.pending, 1);
  },
);

test(
  "owner can distinguish unavailable receiver configuration from an empty registry without exposing credentials",
  { timeout: 30000 },
  async (t) => {
    for (const registrationToken of ["", "invalid short token"]) {
      const fixture = await start(t, true, { registrationToken });
      const { request, owner, token, password, login } = fixture;
      const list = await request(ownerRoute, { cookie: owner });
      assert.equal(list.status, 200);
      assert.equal(list.headers.get("cache-control"), "no-store");
      assert.deepEqual(list.data, {
        pending: 0,
        registration_counts: emptyRegistrationCounts,
        intake_configured: false,
        records: [],
      });
      assert.equal(
        Object.keys(list.data).sort().join(","),
        "intake_configured,pending,records,registration_counts",
      );
      assert.equal(
        (await request(route, { body: event(learner("q")), bearer: token }))
          .status,
        503,
      );
      const noSession = await request(ownerRoute, { bearer: token });
      assert.equal(noSession.status, 401);
      assert.equal(noSession.data.intake_configured, undefined);
      assert.equal(noSession.data.registration_counts, undefined);
      const otherEmail = "diagnostic-staff@example.test";
      assert.equal(
        (
          await request("/api/users", {
            cookie: owner,
            body: {
              name: "Synthetic ordinary admin",
              email: otherEmail,
              role: "admin",
              password,
            },
          })
        ).status,
        200,
      );
      const other = await login(otherEmail);
      const denied = await request(ownerRoute, { cookie: other });
      assert.equal(denied.status, 403);
      assert.equal(denied.data.intake_configured, undefined);
      assert.equal(denied.data.registration_counts, undefined);
      assert.deepEqual(
        (await request(ownerRoute, { cookie: owner })).data,
        list.data,
      );
      await fixture.stop();
    }
  },
);

// An existing binding cannot be transferred by replacing an environment value, or
// by logging in as another Director. The service also rejects credential reuse.
test(
  "owner designation cannot transfer across restarts or reuse the intake key",
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "crm-owner-fixture-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const database = join(dir, "registry.sqlite");
    const first = await start(t, true, { database, reuseIntake: true });
    assert.deepEqual(
      (await first.request(ownerRoute, { cookie: first.owner })).data,
      {
        pending: 0,
        registration_counts: emptyRegistrationCounts,
        intake_configured: false,
        records: [],
      },
    );
    assert.equal(
      (
        await first.request(route, {
          body: event(learner("x")),
          bearer: first.token,
        })
      ).status,
      503,
    );
    const created = await first.request("/api/users", {
      cookie: first.owner,
      body: {
        name: "Other director",
        email: "other-director@example.test",
        role: "admin",
        password: first.password,
      },
    });
    assert.equal(created.status, 200);
    await first.stop();
    const second = await start(t, true, {
      database,
      password: first.password,
      ownerId: String(created.data.id),
    });
    const other = await second.login("other-director@example.test");
    for (const cookie of [second.owner, other])
      assert.equal((await second.request(ownerRoute, { cookie })).status, 403);
    assert.equal(
      (
        await second.request(route, {
          body: event(learner("x")),
          bearer: second.token,
        })
      ).status,
      503,
    );
    assert.equal(
      (
        await second.request("/api/users/1/password", {
          cookie: other,
          body: { password: second.password },
        })
      ).status,
      403,
    );
    await second.stop();
    const restored = await start(t, true, {
      database,
      password: first.password,
    });
    assert.equal(
      (await restored.request(ownerRoute, { cookie: restored.owner })).status,
      200,
    );
  },
);

test(
  "owner explicitly associates existing CRM contact identities without matching or granting access",
  { timeout: 60000 },
  async (t) => {
    const { request, login, owner, password, token } = await start(t);
    const a = learner("d"),
      b = learner("e"),
      c = learner("f");
    const actor = (path, body, cookie = owner, method = "POST") =>
      request(path, { cookie, body, method });
    const register = (id) => request(route, { body: event(id), bearer: token });
    const review = (id) => actor(`${ownerRoute}/${id}/review`, {});
    const records = async () =>
      (await request(ownerRoute, { cookie: owner })).data.records;
    const paymentReview = (id, cookie = owner) =>
      request(`${ownerRoute}/${id}/payment-review`, { cookie });
    const state = async (cookie) =>
      (await request("/api/state", { cookie: cookie || owner })).data;
    async function createContact(label) {
      const result = await actor("/api/contacts", {
        name: `Synthetic ${label}`,
        email: `contact-${label}@example.test`,
        phone: "",
        language: "English",
        consent: false,
      });
      assert.equal(result.status, 200);
      return (await state()).contacts.find((x) => x.id === result.data.id);
    }
    const choose = (id, contact, cookie = owner) =>
      actor(
        `${ownerRoute}/${id}/prepare-association`,
        { contact_id: contact.id, contact_created_at: contact.created_at },
        cookie,
      );
    const confirm = (id, selection, cookie = owner, confirmValue = true) =>
      actor(
        `${ownerRoute}/${id}/associate`,
        {
          contact_id: selection.contact_id,
          contact_reference: selection.contact_reference,
          confirm: confirmValue,
        },
        cookie,
      );
    for (const id of [a, b, c]) assert.equal((await register(id)).status, 200);
    const firstContact = await createContact("one"),
      linkedContact = await createContact("two");
    assert.equal(
      (await choose(a, linkedContact)).status,
      409,
      "review required",
    );
    for (const id of [a, b, c]) assert.equal((await review(id)).status, 200);
    assert.equal((await paymentReview(a)).status, 404);
    assert.equal(
      (
        await choose(a, {
          ...linkedContact,
          created_at: "2026-01-01T00:00:00.000Z",
        })
      ).status,
      409,
    );
    assert.equal(
      (await choose(a, { ...linkedContact, id: 987654321 })).status,
      409,
    );
    assert.equal(
      (
        await actor(`${ownerRoute}/${a}/prepare-association`, {
          contact_id: linkedContact.id,
          contact_created_at: linkedContact.created_at,
          email: "unapproved@example.test",
        })
      ).status,
      400,
    );
    const prep = await choose(a, linkedContact);
    assert.equal(prep.status, 200);
    const selection = prep.data.selection;
    assert.deepEqual(
      Object.keys(selection).sort(),
      [
        "contact_created_at",
        "contact_id",
        "contact_reference",
        "learner_id",
      ].sort(),
    );
    assert.match(selection.contact_reference, /^crm-contact-[a-f0-9]{32}$/);
    assert.deepEqual((await choose(a, linkedContact)).data, prep.data);
    // Even separately prepared references to the same contact resolve to one key;
    // the first explicit association is final.
    const secondSelection = (await choose(b, linkedContact)).data.selection;
    assert.equal(
      secondSelection.contact_reference,
      selection.contact_reference,
    );
    const otherSelection = (await choose(a, firstContact)).data.selection;
    assert.equal((await confirm(a, selection, owner, false)).status, 400);
    assert.equal(
      (await confirm(a, { ...selection, contact_id: firstContact.id })).status,
      409,
    );
    assert.equal(
      (
        await request(`${ownerRoute}/${a}/associate`, {
          body: {
            contact_id: selection.contact_id,
            contact_reference: selection.contact_reference,
            confirm: true,
          },
          bearer: token,
        })
      ).status,
      401,
    );
    let otherAdmin;
    for (const role of ["admin", "manager", "admissions", "instructor"]) {
      const email = `association-${role}@example.test`;
      assert.equal(
        (
          await actor("/api/users", {
            name: `Synthetic ${role}`,
            email,
            role,
            password,
          })
        ).status,
        200,
      );
      const cookie = await login(email);
      if (role === "admin") otherAdmin = cookie;
      assert.equal((await choose(a, linkedContact, cookie)).status, 403);
      assert.equal((await confirm(a, selection, cookie)).status, 403);
      assert.equal((await request(ownerRoute, { cookie })).status, 403);
      assert.equal((await paymentReview(a, cookie)).status, 403);
    }
    const linked = await confirm(a, selection);
    assert.equal(linked.status, 200);
    assert.equal(
      linked.data.association.contact_reference,
      selection.contact_reference,
    );
    assert.equal(linked.data.association.associated_by, 1);
    const paymentHandoff = await paymentReview(a);
    assert.equal(paymentHandoff.status, 200);
    assert.equal(paymentHandoff.headers.get("cache-control"), "no-store");
    assert.deepEqual(paymentHandoff.data, { selection });
    assert.equal((await paymentReview(b)).status, 404);
    assert.equal((await paymentReview(a, otherAdmin)).status, 403);
    assert.equal(
      (await request(`${ownerRoute}/${a}/payment-review`)).status,
      401,
    );
    assert.equal(
      (
        await request(
          `${ownerRoute}/${a}/payment-review?contact_id=${firstContact.id}`,
          { cookie: owner },
        )
      ).status,
      400,
    );
    assert.deepEqual((await confirm(a, selection)).data, linked.data);
    assert.equal(
      (await confirm(a, otherSelection)).status,
      409,
      "no learner reassignment",
    );
    assert.equal(
      (await confirm(b, secondSelection)).status,
      409,
      "one learner per contact",
    );
    assert.equal((await choose(b, linkedContact)).status, 409);
    const ownerRecords = await records();
    assert.deepEqual(
      ownerRecords.find((x) => x.learner_id === a).association,
      linked.data.association,
    );
    const workspace = await state();
    assert.equal(workspace.enrollments.length, 0);
    assert.equal(workspace.payments.length, 0);
    assert.equal(workspace.contacts.length, 2);
    assert.ok(!JSON.stringify(workspace).includes(selection.contact_reference));
    assert.ok(
      !JSON.stringify(await state(otherAdmin)).includes(
        selection.contact_reference,
      ),
    );
    // Neither direction of merge may silently reassign the associated identity.
    assert.equal(
      (
        await actor(`/api/contacts/${linkedContact.id}/merge`, {
          from_id: firstContact.id,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await actor(`/api/contacts/${firstContact.id}/merge`, {
          from_id: linkedContact.id,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await actor(
          `/api/contacts/${linkedContact.id}`,
          {},
          otherAdmin,
          "DELETE",
        )
      ).status,
      403,
    );
    // A deliberate owner removal tombstones only the lookup, never rewrites the audit.
    assert.equal(
      (await actor(`/api/contacts/${linkedContact.id}`, {}, owner, "DELETE"))
        .status,
      200,
    );
    let association = (await records()).find(
      (x) => x.learner_id === a,
    ).association;
    assert.equal(association.contact_id, null);
    assert.equal((await paymentReview(a)).status, 404);
    assert.equal(association.contact_reference, selection.contact_reference);
    assert.equal(
      association.associated_at,
      linked.data.association.associated_at,
    );
    assert.equal((await confirm(a, selection)).status, 409);
    const trash = (await state()).trash.find((x) => x.kind === "contacts");
    assert.ok(trash);
    assert.equal(
      (await actor(`/api/trash/${trash.id}/restore`, {})).status,
      200,
    );
    const restored = (await state()).contacts.find(
      (x) => x.id === linkedContact.id,
    );
    assert.equal(restored.created_at, linkedContact.created_at);
    assert.equal(
      (await choose(b, restored)).status,
      409,
      "restored linked identity remains retired",
    );
    assert.equal(
      (await actor(`/api/contacts/${restored.id}`, {}, owner, "DELETE")).status,
      200,
    );
    const replacement = await createContact("replacement");
    assert.equal(
      replacement.id,
      linkedContact.id,
      "fixture must reuse the integer ID",
    );
    assert.notEqual(replacement.created_at, linkedContact.created_at);
    const replacementRef = (await choose(b, replacement)).data.selection;
    assert.notEqual(
      replacementRef.contact_reference,
      selection.contact_reference,
    );
    assert.equal((await confirm(b, replacementRef)).status, 200);
    assert.equal((await paymentReview(a)).status, 404);
    assert.deepEqual((await paymentReview(b)).data, {
      selection: replacementRef,
    });
    assert.equal(
      (await records()).find((x) => x.learner_id === a).association.contact_id,
      null,
    );
    // An unassociated merge invalidates both prepared references, so neither
    // stale selection can confirm after the cards have been merged.
    const mergedFrom = await createContact("merge-from"),
      mergedKeep = await createContact("merge-keep");
    const staleFrom = (await choose(c, mergedFrom)).data.selection,
      staleKeep = (await choose(c, mergedKeep)).data.selection;
    assert.equal(
      (
        await actor(`/api/contacts/${mergedKeep.id}/merge`, {
          from_id: mergedFrom.id,
        })
      ).status,
      200,
    );
    assert.equal((await confirm(c, staleFrom)).status, 409);
    assert.equal((await confirm(c, staleKeep)).status, 409);
    const merged = (await state()).contacts.find((x) => x.id === mergedKeep.id);
    const fresh = (await choose(c, merged)).data.selection;
    assert.notEqual(fresh.contact_reference, staleKeep.contact_reference);
    assert.equal((await confirm(c, fresh)).status, 200);
    // Portal deletion is terminal; no operational association is visible/usable.
    assert.equal(
      (await request(route, { body: event(b, true), bearer: token })).data
        .status,
      "DELETED",
    );
    assert.equal((await choose(b, replacement)).status, 404);
    assert.equal((await paymentReview(b)).status, 404);
    assert.equal((await confirm(b, replacementRef)).status, 404);
    assert.equal((await register(b)).data.status, "DELETED");
    assert.ok(!(await records()).some((x) => x.learner_id === b));
  },
);

test("migration 021 is additive to an existing registration and CRM contact, and identity/audit rows cannot be reassigned", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const migrationDir = new URL("../server/migrations/", import.meta.url);
    const names = (await readdir(migrationDir))
      .filter((name) => name.endsWith(".sql"))
      .sort();
    db.exec("PRAGMA foreign_keys=ON");
    for (const name of names.filter(
      (name) => name < "021_portal_contact_associations.sql",
    )) {
      const sql = await readFile(new URL(name, migrationDir), "utf8");
      const rebuild = sql.startsWith("-- luminol:rebuild");
      if (rebuild) db.exec("PRAGMA foreign_keys=OFF");
      db.exec(sql);
      if (rebuild) db.exec("PRAGMA foreign_keys=ON");
    }
    db.prepare(
      "INSERT INTO users(id,name,email,role,password_hash) VALUES(1,?,?,?,?)",
    ).run(
      "Synthetic owner",
      "migration@example.test",
      "admin",
      "fixture-unused",
    );
    db.prepare(
      "INSERT INTO contacts(id,name,email,created_at) VALUES(7,?,?,?)",
    ).run(
      "Synthetic learner",
      "legacy@example.test",
      "2026-10-01T00:00:00.000Z",
    );
    db.prepare(
      "INSERT INTO portal_student_registrations(learner_id,registered_at,reviewed_at,reviewed_by) VALUES(?,?,?,1)",
    ).run(
      learner("g"),
      event(learner("g")).verified_at,
      event(learner("g")).verified_at,
    );
    const oldContact = db.prepare("SELECT * FROM contacts WHERE id=7").get();
    const oldRegistration = db
      .prepare("SELECT * FROM portal_student_registrations")
      .get();
    db.exec(
      await readFile(
        new URL("021_portal_contact_associations.sql", migrationDir),
        "utf8",
      ),
    );
    assert.deepEqual(
      db.prepare("SELECT * FROM contacts WHERE id=7").get(),
      oldContact,
    );
    assert.deepEqual(
      db.prepare("SELECT * FROM portal_student_registrations").get(),
      oldRegistration,
    );
    assert.equal(
      db.prepare("SELECT COUNT(*) n FROM crm_portal_contact_references").get()
        .n,
      0,
    );
    assert.equal(
      db
        .prepare("SELECT COUNT(*) n FROM portal_student_contact_associations")
        .get().n,
      0,
    );
    const ref = "crm-contact-" + "a".repeat(32);
    db.prepare(
      "INSERT INTO crm_portal_contact_references VALUES(?,7,7,?,?,1)",
    ).run(ref, oldContact.created_at, oldContact.created_at);
    db.prepare(
      "INSERT INTO portal_student_contact_associations VALUES(?,?,?,1)",
    ).run(oldRegistration.learner_id, ref, oldRegistration.registered_at);
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE portal_student_contact_associations SET associated_at=? WHERE learner_id=?",
          )
          .run("changed", oldRegistration.learner_id),
      /immutable/,
    );
    assert.throws(
      () =>
        db
          .prepare(
            "DELETE FROM portal_student_contact_associations WHERE learner_id=?",
          )
          .run(oldRegistration.learner_id),
      /immutable/,
    );
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE crm_portal_contact_references SET contact_reference=? WHERE contact_reference=?",
          )
          .run("crm-contact-" + "b".repeat(32), ref),
      /cannot be changed/,
    );
    db.prepare("DELETE FROM contacts WHERE id=7").run();
    assert.equal(
      db
        .prepare(
          "SELECT contact_id FROM crm_portal_contact_references WHERE contact_reference=?",
        )
        .get(ref).contact_id,
      null,
    );
    db.prepare(
      "INSERT INTO contacts(id,name,email,created_at) VALUES(7,?,?,?)",
    ).run("Other learner", "other@example.test", "2026-12-27T00:00:00.000Z");
    assert.throws(
      () =>
        db
          .prepare(
            "UPDATE crm_portal_contact_references SET contact_id=7 WHERE contact_reference=?",
          )
          .run(ref),
      /cannot be changed/,
    );
    assert.equal(
      db
        .prepare(
          "SELECT contact_reference FROM portal_student_contact_associations WHERE learner_id=?",
        )
        .get(oldRegistration.learner_id).contact_reference,
      ref,
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test(
  "owner backup restores operational identities without resurrecting copied sessions",
  { timeout: 30000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "crm-backup-restore-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const live = await start(t, true, {
      database: join(folder, "source.sqlite"),
    });
    const a = learner("x"),
      b = learner("y");
    const ownerRequest = (path, body) =>
      live.request(path, { cookie: live.owner, body });
    for (const id of [a, b]) {
      assert.equal(
        (await live.request(route, { body: event(id), bearer: live.token }))
          .status,
        200,
      );
    }
    assert.equal(
      (await ownerRequest(`${ownerRoute}/${a}/review`, {})).status,
      200,
    );
    assert.equal(
      (await live.request(route, { body: event(b, true), bearer: live.token }))
        .status,
      200,
    );
    const c = await ownerRequest("/api/contacts", {
      name: "Synthetic restore contact",
      email: "restore-contact@example.test",
    });
    assert.equal(c.status, 200);
    const sourceState = (await ownerRequest("/api/state")).data;
    const contact = sourceState.contacts.find((x) => x.id === c.data.id);
    const selection = await ownerRequest(
      `${ownerRoute}/${a}/prepare-association`,
      { contact_id: contact.id, contact_created_at: contact.created_at },
    );
    assert.equal(selection.status, 200);
    const linked = await ownerRequest(`${ownerRoute}/${a}/associate`, {
      contact_id: selection.data.selection.contact_id,
      contact_reference: selection.data.selection.contact_reference,
      confirm: true,
    });
    assert.equal(linked.status, 200);
    // Add only synthetic bearer credentials directly to the disposable source.
    // Export must remove these access capabilities from the copy, not the source.
    const resetToken = randomBytes(32).toString("hex");
    const botToken = randomBytes(32).toString("hex");
    const original = new DatabaseSync(join(folder, "source.sqlite"));
    try {
      original
        .prepare(
          "INSERT INTO password_resets (token_hash,user_id,expires,used) VALUES (?,1,?,0)",
        )
        .run(
          createHash("sha256").update(resetToken).digest("hex"),
          Date.now() + 600000,
        );
      original
        .prepare(
          "INSERT INTO bot_sessions (token,contact_id,lang,created_at) VALUES (?,?,'fr',?)",
        )
        .run(botToken, contact.id, new Date().toISOString());
    } finally {
      original.close();
    }
    const expected = (await ownerRequest(ownerRoute)).data;
    const exported = await live.request("/api/admin/backup", {
      cookie: live.owner,
      binary: true,
    });
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("cache-control"), "no-store");
    assert.match(exported.headers.get("content-disposition"), /attachment/);
    const backupPath = join(folder, "restored.sqlite");
    await writeFile(backupPath, exported.data);
    const copy = new DatabaseSync(backupPath);
    try {
      assert.equal(
        copy.prepare("PRAGMA integrity_check").get().integrity_check,
        "ok",
      );
      assert.deepEqual(copy.prepare("PRAGMA foreign_key_check").all(), []);
      assert.deepEqual(
        {
          login: copy.prepare("SELECT COUNT(*) AS n FROM auth_sessions").get()
            .n,
          reset: copy.prepare("SELECT COUNT(*) AS n FROM password_resets").get()
            .n,
          chat: copy.prepare("SELECT COUNT(*) AS n FROM bot_sessions").get().n,
        },
        { login: 0, reset: 0, chat: 0 },
        "backup must not revive copied access credentials",
      );
    } finally {
      copy.close();
    }
    assert.equal(
      (await ownerRequest("/api/state")).status,
      200,
      "export must not log out the live account",
    );
    const sourceAfterExport = new DatabaseSync(join(folder, "source.sqlite"));
    try {
      assert.equal(
        sourceAfterExport
          .prepare("SELECT COUNT(*) AS n FROM password_resets WHERE used=0")
          .get().n,
        1,
      );
      assert.equal(
        sourceAfterExport
          .prepare("SELECT COUNT(*) AS n FROM bot_sessions WHERE token=?")
          .get(botToken).n,
        1,
      );
    } finally {
      sourceAfterExport.close();
    }
    const restored = await start(t, true, {
      database: backupPath,
      password: live.password,
    });
    assert.equal(
      (await restored.request("/api/state", { cookie: live.owner })).status,
      401,
    );
    assert.equal(
      (
        await restored.request("/api/password/reset", {
          body: {
            token: resetToken,
            password: randomBytes(24).toString("base64url"),
          },
        })
      ).status,
      400,
    );
    assert.deepEqual(
      (await restored.request(ownerRoute, { cookie: restored.owner })).data,
      expected,
    );
    const restoredState = (
      await restored.request("/api/state", { cookie: restored.owner })
    ).data;
    assert.ok(
      restoredState.contacts.some(
        (x) => x.id === contact.id && x.email === contact.email,
      ),
    );
    assert.equal(
      (
        await restored.request(route, {
          body: event(b),
          bearer: restored.token,
        })
      ).data.status,
      "DELETED",
    );
    assert.equal(
      (
        await restored.request(route, {
          body: event(a),
          bearer: restored.token,
        })
      ).data.replayed,
      true,
    );
    await restored.stop();
    await live.stop();
  },
);
