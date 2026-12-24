const config = window.EASY_HIRING_SUPABASE || {};
const configured = Boolean(config.url && config.anonKey && !config.anonKey.includes("REPLACE_WITH"));
let clientPromise = null;

function getClient() {
  if (!configured) return Promise.resolve(null);
  if (!clientPromise) {
    clientPromise = import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm")
      .then(({ createClient }) => createClient(config.url, config.anonKey));
  }
  return clientPromise;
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
async function saveProfile(supabase, user, role) {
  const first = val("first_name"), second = val("second_name");
  await writeRow(supabase, "profiles", {
    id: user.id,
    email: user.email || val("email"),
    full_name: [first, second].filter(Boolean).join(" ") || undefined,
    first_name: first || undefined,
    second_name: second || undefined,
    phone: val("phone") || undefined,
    role,
    city: val("city") || undefined,
    area: val("area") || undefined
  }, true);
}
async function sendOtp(supabase, email, role, signup) {
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      shouldCreateUser: signup,
      data: {
        role,
        first_name: val("first_name") || undefined,
        second_name: val("second_name") || undefined,
        full_name: [val("first_name"), val("second_name")].filter(Boolean).join(" ") || undefined,
        city: val("city") || undefined,
        area: val("area") || undefined
      }
    }
  });
  if (error) throw error;
}
async function verifyOtp(supabase, email, token) {
  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: "email" });
  if (error) throw error;
  return data.user;
}
async function currentUser(supabase) {
  const { data } = await supabase.auth.getSession();
  return data.session ? data.session.user : null;
}
async function ensureUser(supabase, role, signup) {
  let user = await currentUser(supabase);
  if (user) return user;
  const email = val("email"), code = val("verification_code");
  if (!code) return null;
  user = await verifyOtp(supabase, email, code);
  await saveProfile(supabase, user, role);
  return user;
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
async function savePhaseForm(supabase, user, kind) {
  await saveProfile(supabase, user, kind === "client" ? "client" : "staff");
  if (kind === "client") {
    await writeRow(supabase, "client_requirements", {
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
    }, false);
  } else {
    const docs = await uploadDocuments(supabase, user);
    await writeRow(supabase, "staff_applications", {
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
    }, false);
  }
}

// Send code buttons on hire and apply forms.
document.querySelectorAll("[data-send-code]").forEach((button) => {
  button.addEventListener("click", async () => {
    const email = val("email");
    if (!email) { setStatus("Please write your email address first, then tap Send Code."); return; }
    if (!configured) { setStatus("Email code setup is being finished. You can still send this form on WhatsApp now."); return; }
    button.disabled = true;
    try {
      const supabase = await getClient();
      const form = document.getElementById("phase-two-form");
      const role = form && form.dataset.formKind === "client" ? "client" : "staff";
      await sendOtp(supabase, email, role, true);
      setStatus("Code sent to " + email + ". Write the six digit code here, then submit the form.");
      const code = document.getElementById("verification_code");
      if (code) code.focus();
    } catch (error) {
      setStatus("Code could not be sent. " + error.message + " You can still send this form on WhatsApp.");
    } finally { button.disabled = false; }
  });
});

// Sign up and sign in two step OTP flow.
const accountForm = document.getElementById("account-form");
if (accountForm) {
  let codeSent = false;
  accountForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!accountForm.checkValidity()) { accountForm.reportValidity(); return; }
    const signup = accountForm.dataset.accountKind === "signup";
    const roleInput = accountForm.querySelector('input[name="account_type"]:checked');
    const role = roleInput ? roleInput.value : "client";
    const email = val("email");
    if (!configured) {
      setStatus("Email code setup is being finished, so no code was sent yet. Please continue with the form below and our office will guide you on WhatsApp.");
      return;
    }
    const submit = accountForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const supabase = await getClient();
      if (!codeSent) {
        await sendOtp(supabase, email, role, signup);
        codeSent = true;
        const code = document.getElementById("verification_code");
        if (code) { code.disabled = false; code.required = true; code.focus(); }
        submit.textContent = signup ? "Verify Code and Create Account" : "Verify Code and Sign In";
        setStatus("Code sent to " + email + ". Write the six digit code and tap verify.");
      } else {
        const user = await verifyOtp(supabase, email, val("verification_code"));
        await saveProfile(supabase, user, role);
        setStatus("Verified. Taking you to the next form.");
        window.location.href = role === "staff" ? "../apply/" : "../hire/";
      }
    } catch (error) {
      setStatus("Something did not work. " + error.message);
    } finally { submit.disabled = false; }
  });
}

// Hire and apply forms save to Supabase when signed in or a code is given,
// and always keep WhatsApp as the office backup.
const phaseForm = document.getElementById("phase-two-form");
if (phaseForm) {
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
    const kind = phaseForm.dataset.formKind;
    if (!configured) { openWhatsApp(kind); return; }
    const submit = phaseForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    try {
      const supabase = await getClient();
      const user = await ensureUser(supabase, kind === "client" ? "client" : "staff", true);
      if (!user) {
        setStatus("Please tap Send Code, write the email code, then submit again so your details save in your account. WhatsApp is opening as backup.");
        openWhatsApp(kind);
        return;
      }
      await savePhaseForm(supabase, user, kind);
      setStatus("Saved in your account. WhatsApp is opening so our office also receives your message.");
      openWhatsApp(kind);
    } catch (error) {
      setStatus("Account saving did not work. " + error.message + " WhatsApp is opening so our office still receives your details.");
      openWhatsApp(kind);
    } finally { submit.disabled = false; }
  });
}
