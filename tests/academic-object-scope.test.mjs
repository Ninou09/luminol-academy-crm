import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Independent in-memory CRM with fictional people, courses and credentials.
// It never reads an existing workspace or inherits integration configuration.
test(
  "academic records follow assigned enrollment cohorts",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "academic-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: ":memory:",
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: ownerEmail,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
        try {
          await exited;
        } finally {
          clearTimeout(kill);
        }
      }
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const origin = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Fixture startup timeout")),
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
        reject(new Error("Fixture exited before ready"));
      });
    });
    async function request(
      path,
      { body, method = body === undefined ? "GET" : "POST", cookie } = {},
    ) {
      const res = await fetch(origin + path, {
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "idempotency-key": randomUUID(),
              }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      return {
        status: res.status,
        data: await res.json(),
        headers: res.headers,
      };
    }
    async function login(email) {
      const result = await request("/api/login", { body: { email, password } });
      assert.equal(result.status, 200);
      return result.headers.get("set-cookie").split(";")[0];
    }
    const admin = await login(ownerEmail);
    async function write(path, body, cookie = admin, method = "POST") {
      const result = await request(path, { body, cookie, method });
      assert.equal(result.status, 200, path);
      return result.data;
    }
    async function state(cookie) {
      const result = await request("/api/state", { cookie });
      assert.equal(result.status, 200);
      return result.data;
    }
    async function instructor(label) {
      const email = `instructor-${label}@example.test`;
      const { id } = await write("/api/users", {
        name: `Synthetic instructor ${label}`,
        email,
        role: "instructor",
        password,
      });
      return { id, cookie: await login(email) };
    }
    const a = await instructor("a"),
      b = await instructor("b");
    const { id: program } = await write("/api/programs", {
      name: "Synthetic academic programme",
      category: "Languages",
      description: "",
      duration: "1 month",
      price: 0,
      currency: "DZD",
    });
    async function cohort(label, teacher) {
      return (
        await write("/api/cohorts", {
          name: `Synthetic group ${label}`,
          program_id: program,
          instructor_id: teacher.id,
          capacity: 10,
          start_date: "2026-01-01",
          end_date: "2026-12-31",
        })
      ).id;
    }
    const ca = await cohort("a", a),
      cb = await cohort("b", b);
    async function contact(label) {
      return (
        await write("/api/contacts", {
          name: `Synthetic learner ${label}`,
          email: `${label}@example.test`,
          phone: "",
          language: "English",
          consent: false,
        })
      ).id;
    }
    const shared = await contact("shared"),
      another = await contact("other");
    async function enrollment(person, group) {
      const opportunity = await write("/api/opportunities", {
        contact_id: person,
        program_id: program,
        owner_id: 1,
        source: "Manual",
        service_type: "Course",
      });
      return (
        await write("/api/enroll", {
          opportunity_id: opportunity.id,
          cohort_id: group,
          waitlist: false,
        })
      ).id;
    }
    // One student can legitimately attend more than one cohort. Academic record
    // scope is the enrollment, not merely a contact appearing on both rosters.
    const ea = await enrollment(shared, ca),
      eb = await enrollment(shared, cb),
      ec = await enrollment(another, cb);
    const ga = (
      await write(
        "/api/grades",
        {
          enrollment_id: ea,
          title: "Synthetic A assessment",
          score: 12,
          max_score: 20,
        },
        a.cookie,
      )
    ).id;
    const gb = (
      await write(
        "/api/grades",
        {
          enrollment_id: eb,
          title: "Synthetic B assessment",
          score: 16,
          max_score: 20,
        },
        b.cookie,
      )
    ).id;
    const gc = (
      await write(
        "/api/grades",
        {
          enrollment_id: ec,
          title: "Synthetic B other assessment",
          score: 15,
          max_score: 20,
        },
        b.cookie,
      )
    ).id;
    const aState = await state(a.cookie),
      bState = await state(b.cookie),
      overview = await state(admin);
    assert.deepEqual(
      aState.enrollments.map((e) => e.id),
      [ea],
    );
    assert.deepEqual(
      bState.enrollments.map((e) => e.id).sort((x, y) => x - y),
      [eb, ec],
    );
    assert.ok(
      aState.contacts.some((c) => c.id === shared) &&
        bState.contacts.some((c) => c.id === shared),
    );
    assert.deepEqual(
      aState.grades.map((g) => g.id),
      [ga],
    );
    assert.deepEqual(
      bState.grades.map((g) => g.id).sort((x, y) => x - y),
      [gb, gc],
    );
    assert.deepEqual(
      overview.grades.map((g) => g.id).sort((x, y) => x - y),
      [ga, gb, gc],
    );

    await write(
      `/api/enrollments/${ea}`,
      { status: "Completed" },
      admin,
      "PATCH",
    );
    await write(
      `/api/enrollments/${eb}`,
      { status: "Completed" },
      admin,
      "PATCH",
    );
    for (const id of [eb, ec]) {
      const denied = await request(`/api/enrollments/${id}/certificate`, {
        body: {},
        cookie: a.cookie,
      });
      assert.equal(denied.status, 403);
      assert.equal(denied.data.code, undefined);
    }
    assert.deepEqual((await state(admin)).certificates, []);
    const certA = await write(
      `/api/enrollments/${ea}/certificate`,
      {},
      a.cookie,
    );
    const certB = await write(
      `/api/enrollments/${eb}/certificate`,
      {},
      b.cookie,
    );
    assert.ok(certA.code && certB.code && certA.code !== certB.code);
    assert.deepEqual(
      (await state(a.cookie)).certificates.map((c) => c.enrollment_id),
      [ea],
    );
    assert.deepEqual(
      (await state(b.cookie)).certificates.map((c) => c.enrollment_id),
      [eb],
    );
    assert.deepEqual(
      (await state(admin)).certificates
        .map((c) => c.enrollment_id)
        .sort((x, y) => x - y),
      [ea, eb],
    );
    const existingDenied = await request(`/api/enrollments/${eb}/certificate`, {
      body: {},
      cookie: a.cookie,
    });
    assert.equal(existingDenied.status, 403);
    assert.equal(existingDenied.data.code, undefined);
    assert.equal(
      (await write(`/api/enrollments/${eb}/certificate`, {}, admin)).code,
      certB.code,
    );

    for (const [grade, cookie] of [
      [gb, a.cookie],
      [ga, b.cookie],
      [gc, a.cookie],
    ]) {
      const denied = await request(`/api/grades/${grade}`, {
        body: {},
        method: "DELETE",
        cookie,
      });
      assert.equal(denied.status, 403);
    }
    assert.deepEqual(
      (await state(admin)).grades.map((g) => g.id).sort((x, y) => x - y),
      [ga, gb, gc],
    );
    await write(`/api/grades/${ga}`, {}, a.cookie, "DELETE");
    await write(`/api/grades/${gb}`, {}, admin, "DELETE");
    assert.deepEqual(
      (await state(admin)).grades.map((g) => g.id),
      [gc],
    );
    assert.deepEqual((await state(a.cookie)).grades, []);
    assert.deepEqual(
      (await state(b.cookie)).grades.map((g) => g.id),
      [gc],
    );

    // Placement results belong to a contact, rather than a single enrollment.
    const placement = (contact_id, test_name) => ({
      contact_id,
      test_name,
      score: 12,
      max_score: 20,
      notes: "",
    });
    const pa = (
      await write(
        "/api/placement",
        placement(shared, "Synthetic shared placement"),
        a.cookie,
      )
    ).id;
    const pb = (
      await write(
        "/api/placement",
        placement(another, "Synthetic group B placement"),
        b.cookie,
      )
    ).id;
    const pd = (
      await write(
        "/api/placement",
        placement(another, "Synthetic director placement"),
        admin,
      )
    ).id;
    const sortedIds = (rows) => rows.map((r) => r.id).sort((x, y) => x - y);
    assert.deepEqual(sortedIds((await state(a.cookie)).placements), [pa]);
    assert.deepEqual(sortedIds((await state(b.cookie)).placements), [
      pa,
      pb,
      pd,
    ]);
    assert.equal(
      (
        await request("/api/placement", {
          body: placement(another, "Synthetic out-of-scope placement"),
          cookie: a.cookie,
        })
      ).status,
      403,
    );
    for (const id of [pb, pd]) {
      const denied = await request(`/api/placement/${id}`, {
        body: {},
        method: "DELETE",
        cookie: a.cookie,
      });
      assert.equal(denied.status, 403);
    }
    assert.deepEqual(sortedIds((await state(admin)).placements), [pa, pb, pd]);
    await write(`/api/placement/${pa}`, {}, a.cookie, "DELETE");
    await write(`/api/placement/${pb}`, {}, b.cookie, "DELETE");
    await write(`/api/placement/${pd}`, {}, admin, "DELETE");
    assert.deepEqual((await state(admin)).placements, []);

    // Contact-scoped notifications follow the same roster boundary. Existing
    // valid notifications must also disappear from a former recipient's view
    // when the assigned cohort changes.
    const assignedPreview = "Synthetic assigned-contact review";
    const sharedPreview = "Synthetic shared-contact review";
    assert.equal(
      (await write("/api/comments", {
        contact_id: another,
        body: assignedPreview,
        mentions: [a.id, b.id],
      })).mentioned,
      1,
    );
    const hasPreview = (snapshot, text) =>
      snapshot.notifications.some((row) => row.kind === "mention" && row.text.includes(text));
    assert.equal(hasPreview(await state(a.cookie), assignedPreview), false);
    assert.equal(hasPreview(await state(b.cookie), assignedPreview), true);
    assert.equal(
      (await write("/api/comments", {
        contact_id: shared,
        body: sharedPreview,
        mentions: [a.id, b.id],
      })).mentioned,
      2,
    );
    assert.equal(hasPreview(await state(a.cookie), sharedPreview), true);
    assert.equal(hasPreview(await state(b.cookie), sharedPreview), true);
    await write(`/api/cohorts/${cb}`, { instructor_id: a.id }, admin, "PATCH");
    const former = await state(b.cookie);
    assert.equal(former.contacts.some((row) => row.id === another), false);
    assert.equal(hasPreview(former, assignedPreview), false);
    assert.equal(hasPreview(former, sharedPreview), false);
    assert.equal(hasPreview(await state(a.cookie), sharedPreview), true);
  },
);
