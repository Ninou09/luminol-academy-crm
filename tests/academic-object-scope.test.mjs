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
    const opportunity = await write("/api/opportunities", {
      contact_id: another,
      program_id: program,
      owner_id: 1,
      source: "Manual",
      service_type: "Course",
    });
    const valueFixtures = [];
    for (const [entity, records] of [
      ["contact", [shared, another]],
      ["cohort", [ca, cb]],
      ["opportunity", [opportunity.id]],
    ]) {
      const { id: field_id } = await write("/api/custom-fields", {
        entity,
        label: "Synthetic " + entity,
        kind: "text",
      });
      for (const record_id of records) {
        const value = "Synthetic confidential " + entity + " " + record_id;
        await write(
          "/api/custom-values",
          { field_id, record_id, value },
          admin,
          "PUT",
        );
        valueFixtures.push({ entity, field_id, record_id, value });
      }
    }
    await write(`/api/contacts/${shared}/portal-link`, {});
    await write(`/api/contacts/${another}/portal-link`, {});
    const assertScope = async (cookie, visible) => {
      const s = await state(cookie);
      const canonical = (rows) =>
        rows
          .map((v) => [v.field_id, v.record_id, v.value])
          .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      assert.deepEqual(
        canonical(s.customValues),
        canonical(valueFixtures.filter(visible)),
      );
      assert.ok(
        s.contacts.every((c) => !Object.hasOwn(c, "portal_token_hash")),
      );
      return s;
    };
    const ownA = await assertScope(
      a.cookie,
      (v) =>
        (v.entity === "contact" && v.record_id === shared) ||
        (v.entity === "cohort" && v.record_id === ca),
    );
    assert.deepEqual(ownA.portalLinks, [shared]);
    const ownB = await assertScope(
      b.cookie,
      (v) =>
        v.entity === "contact" || (v.entity === "cohort" && v.record_id === cb),
    );
    assert.deepEqual(
      ownB.portalLinks.sort((x, y) => x - y),
      [shared, another].sort((x, y) => x - y),
    );
    const ownerView = await assertScope(admin, () => true);
    assert.deepEqual(
      ownerView.portalLinks.sort((x, y) => x - y),
      [shared, another].sort((x, y) => x - y),
    );
    const ownDetail = await request(`/api/contacts/${shared}`, {
      cookie: a.cookie,
    });
    assert.equal(ownDetail.status, 200);
    assert.ok(!Object.hasOwn(ownDetail.data.contact, "portal_token_hash"));
    assert.equal(
      (await request(`/api/contacts/${another}`, { cookie: a.cookie })).status,
      403,
    );
    const csv = await fetch(origin + "/api/export/contacts", {
      headers: { cookie: admin },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(csv.status, 200);
    assert.ok(!(await csv.text()).includes("portal_token_hash"));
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

    await t.test("consultation records follow the assigned specialist", async () => {
      const deskEmail = "synthetic-desk@example.test";
      await write("/api/users", {
        name: "Synthetic desk",
        email: deskEmail,
        role: "admissions",
        password,
      });
      const desk = await login(deskEmail);
      const booking = (staff_id, contact_id, hour, title) => ({
        kind: "Consultation",
        title,
        staff_id,
        contact_id,
        starts_at: `2027-02-01T${hour}:00:00.000Z`,
        ends_at: `2027-02-01T${hour}:30:00.000Z`,
        allow_overlap: true,
      });
      const own = (await write("/api/appointments", booking(a.id, shared, "09", "Synthetic A booking"), a.cookie)).id;
      const peer = (await write("/api/appointments", booking(b.id, shared, "10", "Synthetic B booking"), b.cookie)).id;
      const unassigned = (await write("/api/appointments", booking(null, shared, "11", "Synthetic desk booking"), desk)).id;
      const other = (await write("/api/appointments", booking(b.id, another, "12", "Synthetic other booking"))).id;
      const personal = (await write("/api/appointments", booking(a.id, null, "13", "Synthetic personal time"), a.cookie)).id;
      assert.deepEqual(sortedIds((await state(a.cookie)).appointments), [own, personal]);
      assert.deepEqual(sortedIds((await state(b.cookie)).appointments), [peer, other]);
      assert.deepEqual(sortedIds((await state(admin)).appointments), [own, peer, unassigned, other, personal]);
      assert.deepEqual(sortedIds((await state(desk)).appointments), [own, peer, unassigned, other, personal]);
      const deny = async (path, body, method = "POST") => {
        const response = await request(path, { body, method, cookie: a.cookie });
        assert.equal(response.status, 403, path);
      };
      for (const id of [peer, unassigned, other]) {
        await deny(`/api/appointments/${id}`, { title: "Synthetic wrong assignment" }, "PATCH");
        await deny(`/api/appointments/${id}/checkin`, {});
        await deny(`/api/appointments/${id}/note`, { text: "Synthetic wrong assignment" });
        await deny("/api/reminders", { kind: "appointment", ref_id: id });
        await deny(`/api/appointments/${id}`, {}, "DELETE");
      }
      // The reminder-linked send path must reject these records before any
      // provider work. This fixture has no configured messaging credentials.
      await deny("/api/whatsapp/send", {
        contact_id: shared, kind: "appointment", ref_id: peer,
        text: "Synthetic scope check",
      });
      const mismatchedReminder = await request("/api/whatsapp/send", {
        body: { contact_id: another, kind: "appointment", ref_id: own, text: "Synthetic scope check" },
        cookie: admin,
      });
      assert.equal(mismatchedReminder.status, 403);
      await deny("/api/appointments", booking(b.id, shared, "14", "Synthetic wrong specialist"));
      await deny("/api/appointments", booking(null, shared, "14", "Synthetic no specialist"));
      await deny("/api/appointments", booking(a.id, another, "14", "Synthetic wrong learner"));
      await deny(`/api/appointments/${own}`, { staff_id: b.id }, "PATCH");
      await deny(`/api/appointments/${own}`, { contact_id: another }, "PATCH");
      const conflict = await request("/api/appointments", {
        body: { ...booking(a.id, shared, "10", "Synthetic conflict"), allow_overlap: false },
        cookie: a.cookie,
      });
      assert.equal(conflict.status, 409);
      assert.equal(conflict.data.overlap, true);
      assert.equal(JSON.stringify(conflict.data).includes("Synthetic B booking"), false);
      let allBookings = await state(admin);
      assert.deepEqual(sortedIds(allBookings.appointments), [own, peer, unassigned, other, personal]);
      assert.equal(allBookings.appointments.find((x) => x.id === peer).title, "Synthetic B booking");
      assert.equal(allBookings.appointments.find((x) => x.id === peer).checked_in_at, "");
      assert.deepEqual((await state(a.cookie)).sessionNotes, []);
      assert.deepEqual((await state(a.cookie)).reminders, []);
      await write(`/api/appointments/${own}`, { title: "Synthetic updated booking" }, a.cookie, "PATCH");
      await write(`/api/appointments/${own}/checkin`, {}, a.cookie);
      await write(`/api/appointments/${own}/note`, { text: "Synthetic own note" }, a.cookie);
      const ra = (await write("/api/reminders", { kind: "appointment", ref_id: own }, a.cookie)).id;
      const rb = (await write("/api/reminders", { kind: "appointment", ref_id: peer }, b.cookie)).id;
      await write(`/api/appointments/${unassigned}/checkin`, {}, desk);
      assert.deepEqual((await state(a.cookie)).sessionNotes.map((n) => n.appointment_id), [own]);
      assert.deepEqual(sortedIds((await state(a.cookie)).reminders), [ra]);
      assert.deepEqual(sortedIds((await state(b.cookie)).reminders), [rb]);
      await write(`/api/appointments/${own}`, { staff_id: b.id, allow_overlap: true }, admin, "PATCH");
      const afterA = await state(a.cookie), afterB = await state(b.cookie);
      assert.deepEqual(sortedIds(afterA.appointments), [personal]);
      assert.deepEqual(afterA.sessionNotes, []);
      assert.deepEqual(afterA.reminders, []);
      assert.deepEqual(sortedIds(afterB.appointments), [own, peer, other]);
      assert.deepEqual(afterB.sessionNotes, []);
      assert.deepEqual(sortedIds(afterB.reminders), [ra, rb]);
      await deny(`/api/appointments/${own}/note`, { text: "Synthetic old assignment" });
      assert.equal((await request(`/api/appointments/${own}/note`, {
        body: { text: "Synthetic other author" }, cookie: b.cookie,
      })).status, 403);
      await write(`/api/appointments/${own}`, { title: "Synthetic reassigned booking" }, b.cookie, "PATCH");
      await write(`/api/appointments/${personal}`, {}, a.cookie, "DELETE");
      allBookings = await state(admin);
      assert.deepEqual(sortedIds(allBookings.appointments), [own, peer, unassigned, other]);
      for (const id of [own, peer, unassigned, other])
        await write(`/api/appointments/${id}`, {}, admin, "DELETE");
      assert.deepEqual((await state(admin)).appointments, []);
    });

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
