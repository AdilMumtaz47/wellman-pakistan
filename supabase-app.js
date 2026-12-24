const config = window.EASY_HIRING_SUPABASE || {};
const configured = Boolean(config.url && config.anonKey && !config.anonKey.includes("REPLACE_WITH"));
let clientPromise = null;

function getClient() {
  if (!configured) return Promise.resolve(null);
  if (!clientPromise) {
    // The library is self hosted in supabase-lib.js so sign in never
    // depends on a third party CDN being reachable from the visitor
    // network. The CDN stays only as a fallback if the local file
    // failed to load, and a failed load is never cached, so tapping
    // the button again really retries instead of failing forever.
    clientPromise = Promise.resolve().then(() => {
      if (window.supabase && window.supabase.createClient) {
        return window.supabase.createClient(config.url, config.anonKey);
      }
      return import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm")
        .then(({ createClient }) => createClient(config.url, config.anonKey));
    }).catch((error) => { clientPromise = null; throw error; });
  }
  return clientPromise;
}
function isNetworkError(error) {
  return /failed to fetch|networkerror|load failed|network request failed/i.test((error && error.message) || "");
}
function val(id) { const el = document.getElementById(id); return el ? el.value.trim() : ""; }
function setStatus(text) {
  let el = document.getElementById("account-status") || document.getElementById("form-status");
  if (!el) return;
  el.textContent = text; el.hidden = false;
}
function numberOrNull(text) {
  const n = Number(String(text || "").replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}
// Insert or upsert while tolerating optional columns that may not exist yet.
// If PostgREST reports an unknown column, that key is dropped and retried.
async function writeRow(supabase, table, payload, upsert) {
  const row = { ...payload };
  for (let attempt = 0; attempt < 12; attempt++) {
    const query = upsert
      ? supabase.from(table).upsert(row, { onConflict: "id" })
      : supabase.from(table).insert(row);
    const { error } = await query;
    if (!error) return;
    const match = /'([a-z_]+)' column|column "?([a-z_]+)"?/i.exec(error.message || "");
    const column = match && (match[1] || match[2]);
    if (column && column in row && column !== "id") { delete row[column]; continue; }
    throw error;
  }
  throw new Error("Could not save to " + table);
}
async function updateRow(supabase, table, id, ownerColumn, ownerId, payload) {
  const row = { ...payload };
  for (let attempt = 0; attempt < 12; attempt++) {
    const { data, error } = await supabase.from(table).update(row).eq("id", id).eq(ownerColumn, ownerId).select("id");
    if (!error) {
      if (!data || !data.length) throw new Error("This form could not be found in your account.");
      return;
    }
    const match = /'([a-z_]+)' column|column "?([a-z_]+)"?/i.exec(error.message || "");
    const column = match && (match[1] || match[2]);
    if (column && column in row) { delete row[column]; continue; }
    throw error;
  }
  throw new Error("Could not update " + table);
}
async function saveProfile(supabase, user, role, forceRole) {
  const meta = user.user_metadata || {};
  let existing = {};
  try {
    const { data } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
    existing = data || {};
  } catch (error) { existing = {}; }
  const first = val("first_name") || meta.first_name || existing.first_name || "";
  const second = val("second_name") || meta.second_name || existing.second_name || "";
  const core = {
    id: user.id,
    email: user.email || val("email") || existing.email,
    full_name: [first, second].filter(Boolean).join(" ") || meta.full_name || existing.full_name || undefined,
    phone: val("phone") || meta.phone || existing.phone || undefined,
    role: forceRole ? role : (existing.role || role || meta.role || undefined),
    city: val("city") || meta.city || existing.city || undefined
  };
  Object.keys(core).forEach((key) => { if (core[key] === undefined) delete core[key]; });
  // Save core columns first so optional columns can never block city, phone or role.
  const { data: updated, error: updateError } = await supabase
    .from("profiles").update(core).eq("id", user.id).select("*");
  let saved = updated && updated[0];
  if (!saved) {
    const { data: inserted, error: insertError } = await supabase
      .from("profiles").insert(core).select("*");
    if (insertError) throw updateError || insertError;
    saved = inserted && inserted[0];
  }
  if (!saved) throw new Error("Profile could not be saved. Please try again.");
  for (const key of ["phone", "role", "city"]) {
    if (core[key] && saved[key] !== core[key]) {
      throw new Error("Profile " + key + " could not be saved. Please try again.");
    }
  }
  // Optional detail columns, ignored if the table does not have them yet.
  const optional = {
    first_name: first || undefined,
    second_name: second || undefined,
    area: val("area") || meta.area || existing.area || undefined
  };
  Object.keys(optional).forEach((key) => { if (optional[key] === undefined) delete optional[key]; });
  if (Object.keys(optional).length) {
    try { await supabase.from("profiles").update(optional).eq("id", user.id); } catch (error) {}
  }
  return saved;
}
function safeNext() {
  const next = new URLSearchParams(window.location.search).get("next");
  return next === "hire" || next === "apply" || next === "admin" || next === "account" ? next : "";
}
function formPath(kindOrRole) {
  return kindOrRole === "staff" || kindOrRole === "apply" ? "../apply/" : "../hire/";
}
function accountPath(page, next, role, created) {
  const params = new URLSearchParams();
  if (next) params.set("next", next);
  if (role) params.set("role", role);
  if (created) params.set("created", "1");
  const query = params.toString();
  return "../" + page + "/" + (query ? "?" + query : "");
}
async function sendOtp(supabase, email, role, signup) {
  const request = () => supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: signup,
      emailRedirectTo: window.location.origin + "/sign-in/",
      data: {
        role,
        first_name: val("first_name") || undefined,
        second_name: val("second_name") || undefined,
        full_name: [val("first_name"), val("second_name")].filter(Boolean).join(" ") || undefined,
        phone: val("phone") || undefined,
        city: val("city") || undefined,
        area: val("area") || undefined
      }
    }
  });
  let result;
  try {
    result = await request();
  } catch (error) {
    if (!isNetworkError(error)) throw error;
    // One quiet retry covers a brief network drop.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    result = await request();
  }
  if (result.error) {
    if (isNetworkError(result.error)) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      result = await request();
    }
    if (result.error) throw result.error;
  }
}
async function verifyOtp(supabase, email, token, signup) {
  const cleanToken = String(token || "").replace(/\D/g, "");
  // A code can be consumed and a session created even when a duplicate
  // submit or a slow response makes Supabase report the token as expired.
  // Always trust a matching live session over that stale error.
  const existing = await currentUser(supabase);
  if (existing && (!existing.email || existing.email.toLowerCase() === email.toLowerCase())) {
    return existing;
  }
  const types = signup ? ["email", "signup"] : ["email"];
  let lastError = null;
  for (const type of types) {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: cleanToken, type });
    if (!error && data && data.user) return data.user;
    lastError = error;
    const sessionUser = await currentUser(supabase);
    if (sessionUser && (!sessionUser.email || sessionUser.email.toLowerCase() === email.toLowerCase())) {
      return sessionUser;
    }
    if (!/expired|invalid|token|otp/i.test((error && error.message) || "")) break;
  }
  throw lastError || new Error("The code could not be verified. Please request a new code.");
}
async function currentUser(supabase) {
  const { data } = await supabase.auth.getSession();
  return data.session ? data.session.user : null;
}
async function ensureUser(supabase) {
  return currentUser(supabase);
}
function whatsappMessage(kind) {
  const line = (label, id) => val(id) ? label + ": " + val(id) : "";
  let lines;
  if (kind === "client") {
    lines = ["Assalamualaikum, I want to hire staff through Easy Hiring Pakistan.",
      line("Category", "service"), "Name: " + val("first_name") + " " + val("second_name"),
      line("Mobile", "phone"), line("Email", "email"), line("City", "city"), line("Area", "area"),
      line("Duty type", "duty_type"), line("Timings", "timings"), line("Offered salary", "salary"),
      line("Start date", "start_date"), line("Staff needed", "people"), line("Requirement", "message")];
  } else {
    const docs = [];
    [["cnic_front", "CNIC front ready"], ["cnic_back", "CNIC back ready"], ["photo", "Photo ready"],
     ["driving_licence", "Driving licence ready"], ["police_certificate", "Police character certificate ready"]]
      .forEach(([id, label]) => { const el = document.getElementById(id); if (el && el.files.length) docs.push(label); });
    lines = ["Assalamualaikum, I want to register for work through Easy Hiring Pakistan.",
      line("Category", "service"), "Name: " + val("first_name") + " " + val("second_name"),
      line("Father or spouse name", "guardian_name"), line("Age", "age"), line("Mobile", "phone"),
      line("Email", "email"), line("City", "city"), line("Area", "area"),
      line("Qualifications", "qualifications"), line("Experience", "experience"),
      line("Expected salary", "expected_salary"), "Documents: " + docs.join(", "),
      "CNIC and document files are ready for office checking. Please guide me on safe sharing."];
  }
  return lines.filter(Boolean).join("\n");
}
function openWhatsApp(kind) {
  window.open("https://wa.me/923215252052?text=" + encodeURIComponent(whatsappMessage(kind)), "_blank", "noopener");
}
async function uploadDocuments(supabase, user) {
  const paths = {};
  for (const id of ["cnic_front", "cnic_back", "photo", "driving_licence", "police_certificate"]) {
    const input = document.getElementById(id);
    if (!input || !input.files.length) continue;
    const file = input.files[0];
    if (file.size > 10 * 1024 * 1024) throw new Error(file.name + " is larger than 10 MB. Please choose a smaller file.");
    const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = user.id + "/" + id + "-" + Date.now() + "-" + safe;
    const { error } = await supabase.storage.from("documents").upload(path, file, { upsert: false });
    if (error) throw error;
    paths[id] = path;
  }
  return paths;
}
async function savePhaseForm(supabase, user, kind, editId, existingDocs) {
  await saveProfile(supabase, user, kind === "client" ? "client" : "staff", false);
  if (kind === "client") {
    const payload = {
      client_id: user.id,
      title: val("service") + " required in " + val("city"),
      role_needed: val("service"),
      description: [val("message"), "Area: " + val("area"), "Timings: " + val("timings"),
        "Offered salary: " + val("salary"), "Start date: " + (val("start_date") || "Not given"),
        "Mobile: " + val("phone"), "Email: " + val("email")].join("\n"),
      city: val("city"),
      area: val("area"),
      staff_count: numberOrNull(val("people")) || 1,
      salary_min: numberOrNull(val("salary")),
      salary_max: numberOrNull(val("salary")),
      offered_salary: val("salary"),
      employment_type: val("duty_type"),
      duty_type: val("duty_type"),
      timings: val("timings"),
      start_date: val("start_date") || undefined,
      phone: val("phone"),
      email: val("email")
    };
    if (editId) { payload.status = "new"; await updateRow(supabase, "client_requirements", editId, "client_id", user.id, payload); }
    else await writeRow(supabase, "client_requirements", payload, false);
  } else {
    const uploaded = await uploadDocuments(supabase, user);
    const docs = { ...(existingDocs || {}), ...uploaded };
    const payload = {
      applicant_id: user.id,
      full_name: val("first_name") + " " + val("second_name"),
      guardian_name: val("guardian_name"),
      date_of_birth: val("date_of_birth") || undefined,
      age: numberOrNull(val("age")),
      cnic: val("cnic"),
      phone: val("phone"),
      email: val("email"),
      city: val("city"),
      area: val("area"),
      role_applied: val("service"),
      qualifications: val("qualifications"),
      experience: [val("experience"), "Qualifications: " + val("qualifications"),
        "Father or spouse name: " + val("guardian_name"), "Age: " + val("age"),
        "City: " + val("city"), "Area: " + val("area"), "Mobile: " + val("phone"),
        "Email: " + val("email")].join("\n"),
      expected_salary: numberOrNull(val("expected_salary")),
      document_path: Object.values(docs).join(",") || undefined,
      documents: docs
    };
    if (editId) { payload.status = "new"; await updateRow(supabase, "staff_applications", editId, "applicant_id", user.id, payload); }
    else await writeRow(supabase, "staff_applications", payload, false);
  }
}


// Header account state on every page.
async function updateHeaderAuth() {
  const box = document.querySelector(".auth-actions");
  if (!box || !configured) return;
  try {
    const supabase = await getClient();
    const user = await currentUser(supabase);
    if (!user) return;
    const home = box.dataset.home || "./";
    let role = user.user_metadata && user.user_metadata.role;
    if (!role) {
      try {
        const { data } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
        role = data && data.role;
      } catch (error) {}
    }
    const form = role === "admin" ? "admin/" : "account/";
    box.innerHTML =
      '<a class="auth-btn auth-signin" href="' + home + form + '" title="' + (user.email || "Your account") + '">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 5-6 8-6s6.5 2 8 6"/></svg>Account</a>' +
      '<button class="auth-btn auth-signup" type="button" id="header-sign-out">Sign Out</button>';
    document.getElementById("header-sign-out").addEventListener("click", async () => {
      await supabase.auth.signOut();
      window.location.href = home + "sign-in/";
    });
  } catch (error) {}
}
updateHeaderAuth();

// Sign up first, then sign in with the same account. After sign in,
// return to the hire or apply form that sent the person here.
const accountForm = document.getElementById("account-form");
if (accountForm) {
  const signup = accountForm.dataset.accountKind === "signup";
  const params = new URLSearchParams(window.location.search);
  const next = safeNext();
  const roleParam = params.get("role");
  if (roleParam === "client" || roleParam === "staff") {
    const input = accountForm.querySelector('input[name="account_type"][value="' + roleParam + '"]');
    if (input) input.checked = true;
  }
  if (!signup && params.get("created") === "1") {
    setStatus("Account created. Please sign in with the same email address to continue to your form.");
    const savedEmail = sessionStorage.getItem("easyHiringAccountEmail");
    const emailInput = document.getElementById("email");
    if (savedEmail && emailInput) emailInput.value = savedEmail;
  }
  // A person who is already signed in goes straight back to the form.
  if (configured) {
    getClient().then(async (supabase) => {
      const user = await currentUser(supabase);
      if (!user) return;
      const roleInput = accountForm.querySelector('input[name="account_type"]:checked');
      const role = (user.user_metadata && user.user_metadata.role) || (roleInput ? roleInput.value : "client");
      let dest = next ? "../" + next + "/" : "../account/";
      if (!next) {
        try {
          const { data: prof } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
          if (prof && prof.role === "admin") dest = "../admin/";
        } catch (e) {}
      }
      window.location.replace(dest);
    }).catch(() => {});
  }
  const phoneInput = document.getElementById("phone");
  if (phoneInput) phoneInput.addEventListener("input", () => {
    const digits = phoneInput.value.replace(/\D/g, "").slice(0, 11);
    phoneInput.value = digits.length > 4 ? digits.slice(0, 4) + "-" + digits.slice(4) : digits;
  });
  let codeSent = false;
  let busy = false;
  let completed = false;
  accountForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || completed) return;
    if (!accountForm.checkValidity()) { accountForm.reportValidity(); return; }
    const roleInput = accountForm.querySelector('input[name="account_type"]:checked');
    const role = roleInput ? roleInput.value : "client";
    const email = val("email");
    if (!configured) {
      setStatus("Email code setup is being finished, so no code was sent yet. Please try again shortly.");
      return;
    }
    const submit = accountForm.querySelector('button[type="submit"]');
    busy = true;
    submit.disabled = true;
    try {
      const supabase = await getClient();
      if (!codeSent) {
        // Already signed in with this email means no new code is needed.
        const existing = await currentUser(supabase);
        if (existing && existing.email && existing.email.toLowerCase() === email.toLowerCase() && !signup) {
          completed = true;
          setStatus("You are already signed in. Taking you back to your form.");
          window.location.replace(next ? "../" + next + "/" : "../account/");
          return;
        }
        await sendOtp(supabase, email, role, signup);
        codeSent = true;
        const code = document.getElementById("verification_code");
        if (code) { code.disabled = false; code.required = true; code.value = ""; code.focus(); }
        submit.textContent = signup ? "Verify Code and Create Account" : "Verify Code and Sign In";
        setStatus("Code sent to " + email + ". Write the newest six digit code and tap verify once.");
      } else {
        submit.textContent = "Checking your code";
        const user = await verifyOtp(supabase, email, val("verification_code"), signup);
        completed = true;
        // Profile saving must never turn a successful sign in into an error.
        try { await saveProfile(supabase, user, role, signup); } catch (profileError) {}
        if (signup) {
          sessionStorage.setItem("easyHiringAccountEmail", email);
          await supabase.auth.signOut();
          setStatus("Account created. Taking you to sign in with the same account.");
          window.location.replace(accountPath("sign-in", next || (role === "staff" ? "apply" : "hire"), role, true));
        } else {
          sessionStorage.removeItem("easyHiringAccountEmail");
          setStatus("Signed in. Taking you back to your form.");
          let dest = next ? "../" + next + "/" : "../account/";
          if (!next) {
            try {
              const { data: prof } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
              if (prof && prof.role === "admin") dest = "../admin/";
            } catch (e) {}
          }
          window.location.replace(dest);
        }
      }
    } catch (error) {
      const message = (error && error.message) || "Please try again.";
      if (codeSent && /expired|invalid|token|otp/i.test(message)) {
        // The old code is dead, so the next tap must send a fresh code
        // instead of checking the same code again.
        codeSent = false;
        const code = document.getElementById("verification_code");
        if (code) { code.value = ""; code.required = false; }
        submit.textContent = "Send a New Code to My Email";
        setStatus("That code has expired or was already used. Tap the button to get a new code, then write the newest code from your email.");
      } else if (isNetworkError(error)) {
        setStatus("Your browser could not reach our sign in service. Please check your internet connection, turn off any VPN or ad blocker for this site, refresh the page and tap the button again. Trying in Google Chrome also helps.");
      } else if (!signup && /not found|signups not allowed/i.test(message)) {
        setStatus("This email does not have an account yet. Please sign up first, then sign in with the same account.");
      } else {
        setStatus("Something did not work. Please try again. " + message);
      }
    } finally {
      busy = false;
      if (!completed) submit.disabled = false;
    }
  });
}

// Hire and apply are account only. Unauthenticated visitors go to
// sign up first. WhatsApp backup opens only after sign in.
const phaseForm = document.getElementById("phase-two-form");
if (phaseForm) {
  const kind = phaseForm.dataset.formKind;
  const next = kind === "client" ? "hire" : "apply";
  const role = kind === "client" ? "client" : "staff";
  const gate = document.getElementById("auth-gate");
  async function requireSignedIn() {
    if (!configured) {
      if (gate) gate.textContent = "Account sign in setup is being finished. Please try again shortly.";
      return null;
    }
    const supabase = await getClient();
    const user = await currentUser(supabase);
    if (!user) {
      if (gate) gate.textContent = "Please sign up first, then sign in with the same account. Taking you to sign up.";
      window.location.replace(accountPath("sign-up", next, role));
      return null;
    }
    return { supabase, user };
  }
  requireSignedIn().then(async (auth) => {
    if (!auth) return;
    const { supabase, user } = auth;
    const meta = user.user_metadata || {};
    let profile = {};
    try {
      const { data } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
      profile = data || {};
    } catch (error) { profile = {}; }
    const fill = (id, value) => {
      const el = document.getElementById(id);
      if (el && value && !el.value) el.value = value;
    };
    fill("email", user.email || profile.email);
    fill("first_name", profile.first_name || meta.first_name);
    fill("second_name", profile.second_name || meta.second_name);
    fill("phone", profile.phone);
    fill("city", profile.city || meta.city);
    fill("area", profile.area || meta.area);
    const editId = new URLSearchParams(window.location.search).get("edit");
    if (editId) {
      const table = kind === "client" ? "client_requirements" : "staff_applications";
      const owner = kind === "client" ? "client_id" : "applicant_id";
      const { data: row } = await supabase.from(table).select("*").eq("id", editId).eq(owner, user.id).maybeSingle();
      if (row) {
        phaseForm.dataset.editId = editId;
        const set = (id, value) => { const el = document.getElementById(id); if (el && value != null && value !== "") el.value = value; };
        const packed = (text, labelText) => {
          const line = String(text || "").split("\n").find((l) => l.startsWith(labelText + ":"));
          return line ? line.slice(labelText.length + 1).trim() : "";
        };
        if (kind === "client") {
          set("service", row.role_needed); set("duty_type", row.duty_type || row.employment_type);
          set("timings", row.timings || packed(row.description, "Timings"));
          set("salary", row.offered_salary || row.salary_min || packed(row.description, "Offered salary"));
          set("start_date", row.start_date || packed(row.description, "Start date"));
          set("people", row.staff_count); set("city", row.city); set("area", row.area || packed(row.description, "Area"));
          set("phone", row.phone || packed(row.description, "Mobile"));
          set("message", String(row.description || "").split("\nArea:")[0]);
        } else {
          const names = String(row.full_name || "").split(" ");
          set("first_name", names[0]); set("second_name", names.slice(1).join(" "));
          set("guardian_name", row.guardian_name || packed(row.experience, "Father or spouse name"));
          set("date_of_birth", row.date_of_birth); set("age", row.age || packed(row.experience, "Age"));
          set("cnic", row.cnic); set("phone", row.phone || packed(row.experience, "Mobile"));
          set("city", row.city); set("area", row.area || packed(row.experience, "Area"));
          set("service", row.role_applied); set("expected_salary", row.expected_salary);
          set("qualifications", row.qualifications || packed(row.experience, "Qualifications"));
          set("experience", String(row.experience || "").split("\nQualifications:")[0]);
          let docs = row.documents;
          if (typeof docs === "string") { try { docs = JSON.parse(docs); } catch (e) { docs = null; } }
          if (!docs && row.document_path) {
            docs = {};
            String(row.document_path).split(",").forEach((path) => {
              const key = ["cnic_front", "cnic_back", "photo", "driving_licence", "police_certificate"].find((k) => path.includes(k));
              if (key) docs[key] = path.trim();
            });
          }
          phaseForm.dataset.existingDocs = JSON.stringify(docs || {});
          ["cnic_front", "cnic_back", "photo"].forEach((id) => {
            const input = document.getElementById(id);
            if (input && docs && docs[id]) {
              input.required = false;
              const note = phaseForm.querySelector('[data-file-name="' + id + '"]');
              if (note) note.textContent = "Already uploaded. Choose a new file only if you want to replace it.";
            }
          });
        }
        const heading = document.querySelector("main h1");
        if (heading) heading.textContent = kind === "client" ? "Edit your staff requirement" : "Edit your job application";
        const submitBtn = phaseForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.textContent = "Save Changes and Resubmit";
      }
    }
    if (gate) gate.hidden = true;
    phaseForm.hidden = false;
  }).catch(() => {
    if (gate) gate.textContent = "Account check did not work. Please sign up first, then sign in with the same account.";
    window.location.replace(accountPath("sign-up", next, role));
  });

  phaseForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const age = document.getElementById("age");
    const dob = document.getElementById("date_of_birth");
    if (age && age.value && (Number(age.value) < 18 || Number(age.value) > 70)) {
      alert("Please check date of birth. Age must be between 18 and 70 for this form.");
      if (dob) dob.focus();
      return;
    }
    if (!phaseForm.checkValidity()) { phaseForm.reportValidity(); return; }
    const submit = phaseForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    let auth = null;
    try {
      auth = await requireSignedIn();
      if (!auth) return;
      let existingDocs = {};
      try { existingDocs = JSON.parse(phaseForm.dataset.existingDocs || "{}"); } catch (e) {}
      await savePhaseForm(auth.supabase, auth.user, kind, phaseForm.dataset.editId || "", existingDocs);
      setStatus("Saved in your account. WhatsApp is opening so our office also receives your message. Taking you to your dashboard.");
      openWhatsApp(kind);
      setTimeout(() => { window.location.href = "../account/?submitted=1"; }, 900);
    } catch (error) {
      if (!auth) {
        setStatus("Please sign up first, then sign in with the same account to continue.");
        window.location.replace(accountPath("sign-up", next, role));
        return;
      }
      // The person is signed in at this point, so WhatsApp backup is allowed.
      setStatus("Account saving did not work. " + error.message + " WhatsApp is opening so our office still receives your details.");
      openWhatsApp(kind);
    } finally { submit.disabled = false; }
  });
}

// Admin dashboard, role admin only. RLS in Supabase is the real gate,
// this check only decides what the page shows.
const adminDashboard = document.getElementById("admin-dashboard");
if (adminDashboard) {
  const statusEl = document.getElementById("admin-status");
  const searchEl = document.getElementById("admin-search");
  let supabase = null;
  let clients = [];
  let staff = [];
  let profiles = {};
  const STATUSES = ["new", "pending", "reviewing", "contacted", "shortlisted", "approved", "rejected", "placed", "closed"];
  const DOC_LABELS = { cnic_front: "CNIC front", cnic_back: "CNIC back", photo: "Photo", driving_licence: "Driving licence", police_certificate: "Police character certificate" };
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const label = (k) => k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const show = (v) => {
    if (v == null || v === "") return "";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  };
  function docPaths(row) {
    const out = [];
    const add = (name, path) => { if (path && !out.some((d) => d.path === path)) out.push({ name, path: String(path).trim() }); };
    let docs = row.documents;
    if (typeof docs === "string") { try { docs = JSON.parse(docs); } catch (e) { docs = null; } }
    if (docs && typeof docs === "object") Object.entries(docs).forEach(([k, v]) => add(DOC_LABELS[k] || label(k), v));
    if (row.document_path) String(row.document_path).split(",").forEach((p) => {
      const clean = p.trim();
      const key = Object.keys(DOC_LABELS).find((k) => clean.includes(k));
      add(key ? DOC_LABELS[key] : "Document", clean);
    });
    return out.filter((d) => d.path);
  }
  function profileFor(row, kind) {
    return profiles[row.client_id] || profiles[row.applicant_id] || {};
  }
  function titleFor(row, kind) {
    const p = profileFor(row, kind);
    return row.full_name || p.full_name || row.title || row.role_needed || row.role_applied || (kind === "client" ? "Client requirement" : "Staff application");
  }
  function fieldsFor(row, kind) {
    const skip = new Set(["id", "client_id", "applicant_id", "requirement_id", "documents", "document_path", "status", "created_at", "updated_at"]);
    const fields = Object.entries(row).filter(([k, v]) => !skip.has(k) && show(v)).map(([k, v]) => [label(k), show(v)]);
    const p = profileFor(row, kind);
    [["Account name", p.full_name], ["Account email", p.email], ["Account phone", p.phone], ["Account city", p.city], ["Account area", p.area]]
      .forEach(([k, v]) => { if (v && !fields.some((f) => f[1] === String(v))) fields.push([k, String(v)]); });
    return fields;
  }
  function matches(row, kind, q) {
    if (!q) return true;
    return JSON.stringify(row).toLowerCase().includes(q) || JSON.stringify(profileFor(row, kind)).toLowerCase().includes(q);
  }
  function card(row, kind, index) {
    const status = row.status || "new";
    const options = [...new Set([status, ...STATUSES])].map((s) => '<option value="' + esc(s) + '"' + (s === status ? " selected" : "") + ">" + esc(label(s)) + "</option>").join("");
    const when = row.created_at ? new Date(row.created_at).toLocaleString() : "";
    const docs = docPaths(row);
    const docButtons = docs.map((d, i) => '<button type="button" class="admin-doc" data-doc="' + index + ":" + i + '">Open ' + esc(d.name) + "</button>").join("");
    return '<article class="admin-card"><div class="admin-card-head"><div><h3>' + esc(titleFor(row, kind)) + '</h3><p class="admin-meta">' + esc([row.role_needed || row.role_applied, row.city, when].filter(Boolean).join(" | ")) + '</p></div><span class="admin-badge">' + esc(label(status)) + '</span></div>' +
      '<div class="admin-fields">' + fieldsFor(row, kind).map(([k, v]) => '<div class="admin-field"><strong>' + esc(k) + "</strong><span>" + esc(v) + "</span></div>").join("") + "</div>" +
      '<div class="admin-actions"><label>Status <select data-status="' + kind + ":" + index + '">' + options + '</select></label>' +
      '<button type="button" data-save="' + kind + ":" + index + '">Save status</button>' +
      '<button type="button" data-pdf="' + kind + ":" + index + '">Download PDF summary</button>' + docButtons + "</div></article>";
  }
  function render() {
    const q = (searchEl.value || "").trim().toLowerCase();
    const c = clients.map((r, i) => [r, i]).filter(([r]) => matches(r, "client", q));
    const s = staff.map((r, i) => [r, i]).filter(([r]) => matches(r, "staff", q));
    document.getElementById("admin-clients").innerHTML = c.length ? c.map(([r, i]) => card(r, "client", i)).join("") : '<div class="admin-empty">No client requirements found.</div>';
    document.getElementById("admin-staff").innerHTML = s.length ? s.map(([r, i]) => card(r, "staff", i)).join("") : '<div class="admin-empty">No staff applications found.</div>';
    document.getElementById("admin-client-count").textContent = clients.length;
    document.getElementById("admin-staff-count").textContent = staff.length;
    document.getElementById("admin-new-count").textContent = [...clients, ...staff].filter((r) => ["new", "pending", ""].includes(r.status || "")).length;
  }
  async function load() {
    statusEl.hidden = false;
    statusEl.textContent = "Loading records.";
    const [c, s, p] = await Promise.all([
      supabase.from("client_requirements").select("*").order("created_at", { ascending: false }),
      supabase.from("staff_applications").select("*").order("created_at", { ascending: false }),
      supabase.from("profiles").select("*")
    ]);
    if (c.error) throw c.error;
    if (s.error) throw s.error;
    clients = c.data || [];
    staff = s.data || [];
    profiles = {};
    (p.data || []).forEach((row) => { profiles[row.id] = row; });
    adminDashboard.hidden = false;
    statusEl.textContent = "Signed in as admin. Records loaded.";
    render();
  }
  function pdfEscape(text) {
    return String(text).replace(/[^\x20-\x7E]/g, " ").replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  }
  function downloadPdf(row, kind) {
    const lines = ["Easy Hiring Pakistan", kind === "client" ? "Client Requirement Summary" : "Staff Application Summary", titleFor(row, kind), "Status: " + (row.status || "new"), "Submitted: " + (row.created_at || ""), ""];
    fieldsFor(row, kind).forEach(([k, v]) => lines.push(k + ": " + v));
    const docs = docPaths(row);
    if (docs.length) { lines.push("", "Documents in private office storage:"); docs.forEach((d) => lines.push(d.name + ": " + d.path.split("/").pop())); }
    const wrapped = [];
    lines.forEach((line) => {
      const words = String(line).split(/\s+/);
      let cur = "";
      words.forEach((w) => { if ((cur + " " + w).trim().length > 92) { wrapped.push(cur); cur = w; } else cur = (cur + " " + w).trim(); });
      wrapped.push(cur);
    });
    const pages = [];
    for (let i = 0; i < wrapped.length; i += 46) pages.push(wrapped.slice(i, i + 46));
    let objects = [];
    const add = (body) => { objects.push(body); return objects.length; };
    const fontId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const pageIds = [];
    pages.forEach((pageLines) => {
      const stream = "BT /F1 11 Tf 50 790 Td 15 TL " + pageLines.map((l, i) => (i ? "T* " : "") + "(" + pdfEscape(l) + ") Tj").join(" ") + " ET";
      const contentId = add("<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream");
      pageIds.push(add("<< /Type /Page /Parent PAGES_ID 0 R /MediaBox [0 0 595 842] /Contents " + contentId + " 0 R /Resources << /Font << /F1 " + fontId + " 0 R >> >> >>"));
    });
    const pagesId = add("<< /Type /Pages /Kids [" + pageIds.map((id) => id + " 0 R").join(" ") + "] /Count " + pageIds.length + " >>");
    objects = objects.map((o) => o.replace("PAGES_ID", pagesId));
    const catalogId = add("<< /Type /Catalog /Pages " + pagesId + " 0 R >>");
    let pdf = "%PDF-1.4\n";
    const offsets = [0];
    objects.forEach((body, i) => { offsets.push(pdf.length); pdf += (i + 1) + " 0 obj\n" + body + "\nendobj\n"; });
    const xref = pdf.length;
    pdf += "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" + offsets.slice(1).map((o) => String(o).padStart(10, "0") + " 00000 n ").join("\n") + "\n";
    pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root " + catalogId + " 0 R >>\nstartxref\n" + xref + "\n%%EOF";
    const url = URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "easy-hiring-" + kind + "-" + String(titleFor(row, kind)).replace(/[^a-z0-9]+/gi, "-").toLowerCase() + ".pdf";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  adminDashboard.addEventListener("click", async (event) => {
    const save = event.target.closest("[data-save]");
    const pdf = event.target.closest("[data-pdf]");
    const doc = event.target.closest("[data-doc]");
    try {
      if (save) {
        const [kind, index] = save.dataset.save.split(":");
        const row = kind === "client" ? clients[index] : staff[index];
        const table = kind === "client" ? "client_requirements" : "staff_applications";
        const value = adminDashboard.querySelector('[data-status="' + kind + ":" + index + '"]').value;
        save.disabled = true;
        const { error } = await supabase.from(table).update({ status: value }).eq("id", row.id);
        if (error) throw error;
        row.status = value;
        statusEl.textContent = "Status saved as " + label(value) + ".";
        render();
      } else if (pdf) {
        const [kind, index] = pdf.dataset.pdf.split(":");
        downloadPdf(kind === "client" ? clients[index] : staff[index], kind);
      } else if (doc) {
        const [index, docIndex] = doc.dataset.doc.split(":");
        const path = docPaths(staff[index])[docIndex].path;
        doc.disabled = true;
        const { data, error } = await supabase.storage.from("documents").createSignedUrl(path, 3600);
        if (error) throw error;
        window.open(data.signedUrl, "_blank", "noopener");
        doc.disabled = false;
      }
    } catch (error) {
      statusEl.hidden = false;
      statusEl.textContent = "That action did not work. " + ((error && error.message) || "Please try again.");
      if (save) save.disabled = false;
      if (doc) doc.disabled = false;
    }
  });
  searchEl.addEventListener("input", render);
  document.getElementById("admin-refresh").addEventListener("click", () => load().catch((e) => { statusEl.textContent = "Records could not load. " + e.message; }));
  (async () => {
    try {
      if (!configured) { statusEl.textContent = "Account setup is being finished. Please try again shortly."; return; }
      supabase = await getClient();
      const user = await currentUser(supabase);
      if (!user) {
        statusEl.textContent = "Please sign in with the admin account first.";
        window.location.replace("../sign-in/?next=admin");
        return;
      }
      const { data: profile } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
      if (!profile || profile.role !== "admin") {
        statusEl.textContent = "This dashboard is for the admin account only. You are signed in as " + (user.email || "a user") + ", and admin access has not been given to this account yet.";
        return;
      }
      await load();
    } catch (error) {
      statusEl.textContent = "Admin check did not work. " + ((error && error.message) || "Please sign in again.");
    }
  })();
}

// User account dashboard. Shows only the signed in person's own
// submitted forms and status, with edit and resubmit links.
const accountDashboard = document.getElementById("account-dashboard");
if (accountDashboard) {
  const statusEl = document.getElementById("account-dashboard-status");
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const label = (k) => k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  function card(row, kind) {
    const skip = new Set(["id", "client_id", "applicant_id", "requirement_id", "documents", "document_path", "status", "created_at", "updated_at", "cnic", "date_of_birth"]);
    const fields = Object.entries(row).filter(([k, v]) => !skip.has(k) && v != null && v !== "")
      .map(([k, v]) => '<div class="admin-field"><strong>' + esc(label(k)) + "</strong><span>" + esc(typeof v === "object" ? JSON.stringify(v) : v) + "</span></div>").join("");
    const title = row.title || row.role_needed || row.role_applied || (kind === "client" ? "Staff requirement" : "Job application");
    const when = row.created_at ? new Date(row.created_at).toLocaleString() : "";
    const edit = kind === "client" ? "../hire/?edit=" + encodeURIComponent(row.id) : "../apply/?edit=" + encodeURIComponent(row.id);
    return '<article class="admin-card"><div class="admin-card-head"><div><h3>' + esc(title) + '</h3><p class="admin-meta">Submitted ' + esc(when) + '</p></div><span class="admin-badge">' + esc(label(row.status || "new")) + '</span></div><div class="admin-fields">' + fields + '</div><div class="admin-actions"><a class="admin-doc" href="' + edit + '">Edit and resubmit</a></div></article>';
  }
  (async () => {
    try {
      if (!configured) { statusEl.textContent = "Account setup is being finished. Please try again shortly."; return; }
      const supabase = await getClient();
      const user = await currentUser(supabase);
      if (!user) { window.location.replace("../sign-in/?next=account"); return; }
      const { data: profile } = await supabase.from("profiles").select("role,full_name").eq("id", user.id).maybeSingle();
      if (profile && profile.role === "admin") { window.location.replace("../admin/"); return; }
      const [c, s] = await Promise.all([
        supabase.from("client_requirements").select("*").eq("client_id", user.id).order("created_at", { ascending: false }),
        supabase.from("staff_applications").select("*").eq("applicant_id", user.id).order("created_at", { ascending: false })
      ]);
      if (c.error) throw c.error;
      if (s.error) throw s.error;
      const clients = c.data || [], staff = s.data || [];
      document.getElementById("account-client-count").textContent = clients.length;
      document.getElementById("account-staff-count").textContent = staff.length;
      document.getElementById("account-clients").innerHTML = clients.length ? clients.map((r) => card(r, "client")).join("") : '<div class="admin-empty">No staff requirement submitted yet.</div>';
      document.getElementById("account-staff").innerHTML = staff.length ? staff.map((r) => card(r, "staff")).join("") : '<div class="admin-empty">No job application submitted yet.</div>';
      accountDashboard.hidden = false;
      const submitted = new URLSearchParams(window.location.search).get("submitted") === "1";
      statusEl.textContent = submitted ? "Your form was submitted. Its status is shown below and our office will review it." : "Signed in as " + (user.email || "your account") + ". Your submitted forms and status are below.";
    } catch (error) {
      statusEl.textContent = "Your dashboard could not load. " + ((error && error.message) || "Please sign in again.");
    }
  })();
}
