const config = window.EASY_HIRING_SUPABASE || {};
const configured = Boolean(config.url && config.anonKey && !config.anonKey.includes("REPLACE_WITH"));
let clientPromise = null;

function loadSelfHostedLib() {
  // Mobile in app browsers can drop the first library load or serve a
  // stale cached page without the library tag. Reload the self hosted
  // library once with a fresh address instead of depending on a CDN.
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = new URL("supabase-lib.js?v=" + Date.now(), import.meta.url).href;
    script.onload = () => {
      if (window.supabase && window.supabase.createClient) resolve();
      else reject(new Error("Failed to fetch sign in library"));
    };
    script.onerror = () => reject(new Error("Failed to fetch sign in library"));
    setTimeout(() => reject(new Error("Sign in library load timed out")), 15000);
    document.head.appendChild(script);
  });
}
function getClient() {
  if (!configured) return Promise.resolve(null);
  if (!clientPromise) {
    clientPromise = Promise.resolve().then(async () => {
      if (!(window.supabase && window.supabase.createClient)) await loadSelfHostedLib();
      return window.supabase.createClient(config.url, config.anonKey);
    }).catch((error) => { clientPromise = null; throw error; });
  }
  return clientPromise;
}
function isNetworkError(error) {
  return /failed to fetch|networkerror|load failed|network request failed|timed out|timeout|aborted|aborterror/i.test(((error && error.message) || "") + " " + ((error && error.name) || ""));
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
function moneyOrNull(text) {
  // People write 50000, 50,000, 50k, Rs 50,000 per month, or a range.
  // Take the first amount only, never join range numbers together.
  const match = String(text || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(k|thousand|hazar)?/i);
  if (!match) return null;
  let n = Number(match[1]);
  if (match[2]) n *= 1000;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
function normalizePhone(text) {
  let digits = String(text || "").replace(/\D/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(4);
  else if (digits.startsWith("92") && digits.length === 12) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith("3")) digits = "0" + digits;
  digits = digits.slice(0, 11);
  return digits.length > 4 ? digits.slice(0, 4) + "-" + digits.slice(4) : digits;
}
function normalizePhoneField(id) {
  const el = document.getElementById(id);
  if (el && el.value) el.value = normalizePhone(el.value);
  return val(id);
}
function validPakistanMobile(text) {
  return /^03[0-9]{2}-[0-9]{7}$/.test(normalizePhone(text));
}
// Insert or upsert while tolerating optional columns that may not exist yet.
// Only a schema cache error drops a column. Any other error, such as a
// permission, constraint or network error, is reported as it is, so a
// failed save can never look like a successful one.
function unknownColumn(error) {
  const message = (error && error.message) || "";
  if (!/schema cache|PGRST204|could not find/i.test(message + " " + ((error && error.code) || ""))) return "";
  const match = /'([a-z_]+)' column/i.exec(message);
  return match ? match[1] : "";
}
// The old employment_type column has its own narrow check rule and
// rejected plain duty labels such as Day duty. Duty is saved in
// duty_type and in the packed description, so if any older cached
// code path still sends employment_type and the database rejects
// only that duplicate field, drop it once and save the real form.
function rejectedDuplicateColumn(error) {
  const message = (error && error.message) || "";
  return /client_requirements_employment_type_check/i.test(message) ? "employment_type" : "";
}
// Optional or duplicate columns must never lose the whole client form.
// Their values also stay in the packed description or experience text,
// so dropping one rejected optional column still saves a complete
// office record. Core fields are never dropped this way.
const OPTIONAL_COLUMNS = new Set([
  "employment_type", "preferred_age_min", "preferred_age_max",
  "salary_max", "first_name", "second_name", "title",
  "guarantor_name", "guarantor_relation", "guarantor_phone", "reference_name", "reference_phone",
  "location_latitude", "location_longitude", "location_accuracy",
  "location_captured_at", "verified_badge", "office_job_name", "duty_preference",
  "needs_review", "edited_at"
]);
function rejectedOptionalColumn(error, row) {
  const message = ((error && error.message) || "") + " " + ((error && error.details) || "");
  if (!/check constraint|violates|invalid input|out of range/i.test(message)) return "";
  for (const column of OPTIONAL_COLUMNS) {
    if (column in row && new RegExp(column, "i").test(message)) return column;
  }
  return "";
}
async function writeRow(supabase, table, payload, upsert) {
  const row = { ...payload };
  Object.keys(row).forEach((key) => { if (row[key] === undefined) delete row[key]; });
  for (let attempt = 0; attempt < 24; attempt++) {
    const query = upsert
      ? supabase.from(table).upsert(row, { onConflict: "id" }).select("*")
      : supabase.from(table).insert(row).select("*");
    const { data, error } = await query;
    if (!error) return data && data[0] ? data[0] : row;
    // Same form tapped or retried after a slow save. The unique
    // submission id means the first saved row is the real one.
    if (row.submission_id && /duplicate key|unique constraint|23505/i.test(((error && error.message) || "") + " " + ((error && error.code) || ""))) {
      const existing = await supabase.from(table).select("*").eq("submission_id", row.submission_id).maybeSingle();
      if (existing.data) return existing.data;
    }
    const column = unknownColumn(error) || rejectedDuplicateColumn(error) || rejectedOptionalColumn(error, row);
    if (column && column in row && column !== "id") { delete row[column]; continue; }
    throw error;
  }
  throw new Error("Could not save to " + table);
}
async function updateRow(supabase, table, id, ownerColumn, ownerId, payload) {
  const row = { ...payload };
  Object.keys(row).forEach((key) => { if (row[key] === undefined) delete row[key]; });
  for (let attempt = 0; attempt < 24; attempt++) {
    const { data, error } = await supabase.from(table).update(row).eq("id", id).eq(ownerColumn, ownerId).select("*");
    if (!error) {
      if (!data || !data.length) throw new Error("This form could not be found in your account.");
      return data[0];
    }
    const column = unknownColumn(error) || rejectedDuplicateColumn(error) || rejectedOptionalColumn(error, row);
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
  // Mobile number is compulsory for client and staff alike. Only a
  // valid Pakistan mobile is ever written, in one clean format.
  const phone = normalizePhone(val("phone") || meta.phone || existing.phone || "");
  const core = {
    id: user.id,
    email: user.email || val("email") || existing.email,
    full_name: [first, second].filter(Boolean).join(" ") || meta.full_name || existing.full_name || undefined,
    phone: validPakistanMobile(phone) ? phone : undefined,
    // An admin account stays admin even if the person picks Client or
    // Staff on the sign up or sign in form.
    role: existing.role === "admin" ? "admin" : (forceRole ? role : (existing.role || role || (meta.role === "client" || meta.role === "staff" ? meta.role : undefined))),
    city: val("job_city") || val("city") || meta.city || existing.city || undefined
  };
  Object.keys(core).forEach((key) => { if (core[key] === undefined) delete core[key]; });
  // Save core columns first so optional columns can never block city, phone or role.
  const { data: updated, error: updateError } = await supabase
    .from("profiles").update(core).eq("id", user.id).select("*");
  let saved = updated && updated[0];
  if (!saved) {
    // A brand new profile must never be created without a valid
    // mobile number, whichever path reaches here first, sign up,
    // sign in or a form. Old accounts that already have a profile
    // row are not locked out, admin shows Phone missing for them.
    if (!core.phone) {
      throw new Error("Mobile number is compulsory. Please write your mobile number like 0300-1234567.");
    }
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
  return next === "hire" || next === "apply" || next === "admin" || next === "account" || next === "worker-profiles" || next === "for-employers" || /^categories\/[a-z-]+$/.test(next || "") ? next : "";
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
function otpMetadata(role) {
  return {
    role,
    first_name: val("first_name") || undefined,
    second_name: val("second_name") || undefined,
    full_name: [val("first_name"), val("second_name")].filter(Boolean).join(" ") || undefined,
    phone: val("phone") || undefined,
    city: val("job_city") || val("city") || undefined,
    area: val("area") || undefined
  };
}
async function postJsonWithRetries(url, payload, headers, attempts) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
      let response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal: controller ? controller.signal : undefined,
          credentials: "omit",
          cache: "no-store"
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (response.ok) {
        let data = {};
        try { data = await response.json(); } catch (e) {}
        return data;
      }
      let detail = {};
      try { detail = await response.json(); } catch (e) {}
      const message = detail.msg || detail.message || detail.error_description || detail.error || ("Code request failed " + response.status);
      const error = new Error(message);
      error.code = detail.error_code || detail.code;
      error.status = response.status;
      if (response.status < 500 && response.status !== 429) throw error;
      lastError = error;
    } catch (error) {
      if (error && error.status && error.status < 500 && error.status !== 429) throw error;
      lastError = error;
    }
    if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
  }
  throw lastError || new Error("Failed to fetch");
}
async function sendOtpDirect(email, role, signup) {
  const url = config.url + "/auth/v1/otp?redirect_to=" +
    encodeURIComponent(window.location.origin + "/sign-in/");
  return postJsonWithRetries(url,
    { email, create_user: signup, data: otpMetadata(role) },
    { "apikey": config.anonKey, "Authorization": "Bearer " + config.anonKey, "Content-Type": "application/json" },
    1);
}
async function sendOtpViaSite(email, role, signup) {
  // Permanent fallback for phones where the direct Supabase address is
  // blocked by the in app browser, VPN, DNS or mobile network. This
  // request stays on easyhiringpakistan.com, the same address that
  // already loaded the page, so it works where direct requests fail.
  return postJsonWithRetries(window.location.origin + "/api/auth-code",
    { action: "send", email, create_user: signup, data: otpMetadata(role) },
    { "Content-Type": "application/json" },
    1);
}
async function sendOtp(supabase, email, role, signup) {
  // Own domain first, one attempt only. Automatic resends were the
  // stuck user cause, each new code invalidates the previous code,
  // so a person entering the first email code always failed. The
  // own domain route also avoids VPN and in app browser blocks on
  // the direct Supabase address. Direct is only a fallback when the
  // own domain request itself cannot reach the server, and the
  // library is never used to resend for the same reason.
  try {
    return await sendOtpViaSite(email, role, signup);
  } catch (error) {
    const retryable = isNetworkError(error) || (error && error.status >= 500);
    if (!retryable) throw error;
    return sendOtpDirect(email, role, signup);
  }
}
async function verifyOtp(supabase, email, token, signup) {
  const cleanToken = String(token || "").replace(/\D/g, "");
  const existing = await currentUser(supabase).catch(() => null);
  if (existing && (!existing.email || existing.email.toLowerCase() === email.toLowerCase())) return existing;
  // Check through our own domain first, same reason as sending.
  // Direct library check stays as fallback on network failure.
  try {
    const data = await postJsonWithRetries(window.location.origin + "/api/auth-code",
      { action: "verify", email, token: cleanToken, create_user: signup },
      { "Content-Type": "application/json" }, 1);
    if (data && data.access_token && data.refresh_token) {
      const { data: sessionData, error: sessionError } = await supabase.auth.setSession({
        access_token: data.access_token, refresh_token: data.refresh_token
      });
      if (!sessionError && sessionData && sessionData.user) return sessionData.user;
      if (data.user) return data.user;
    }
    throw new Error("The code could not be verified. Please request a new code.");
  } catch (siteError) {
    if (!isNetworkError(siteError) && !(siteError && siteError.status >= 500)) throw siteError;
  }
  const types = signup ? ["email", "signup"] : ["email"];
  let lastError = null;
  for (const type of types) {
    const { data, error } = await supabase.auth.verifyOtp({ email, token: cleanToken, type });
    if (!error && data && data.user) return data.user;
    lastError = error;
    const sessionUser = await currentUser(supabase).catch(() => null);
    if (sessionUser && (!sessionUser.email || sessionUser.email.toLowerCase() === email.toLowerCase())) return sessionUser;
    if (!/expired|invalid|token|otp/i.test((error && error.message) || "")) break;
  }
  throw lastError || new Error("The code could not be verified. Please request a new code.");
}
async function currentUser(supabase) {
  const result = await Promise.race([
    supabase.auth.getSession(),
    new Promise((resolve, reject) => setTimeout(() => reject(new Error("Account check timed out")), 15000))
  ]);
  const data = result && result.data;
  return data && data.session ? data.session.user : null;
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
    const name = (val("first_name") + " " + val("second_name")).trim() || "......";
    lines = ["Assalamualaikum",
      "I am " + name + " From " + (val("home_city") || val("city") || "......."),
      "I have submitted my credentials to register as a " + (val("service") || ".......") + ". I want a job in " + (val("job_city") || val("city") || ".......") + " through Easy Hiring Pakistan. Please consider my CV."];
  }
  return lines.filter(Boolean).join("\n");
}
function whatsappUrl(kind) {
  return "https://wa.me/923358553964?text=" + encodeURIComponent(whatsappMessage(kind));
}
function openWhatsApp(kind, preopened) {
  const url = whatsappUrl(kind);
  // Mobile browsers block a new tab opened after a long async save.
  // The form opens a blank tab during the tap, then sends that tab to
  // WhatsApp only after the save succeeds, and closes it on failure.
  if (preopened && !preopened.closed) {
    try { preopened.location.href = url; return true; } catch (error) {}
  }
  return Boolean(window.open(url, "_blank", "noopener"));
}
async function uploadDocuments(supabase, user) {
  const paths = {};
  for (const id of ["cnic_front", "cnic_back", "photo", "electricity_bill", "driving_licence", "police_certificate"]) {
    const input = document.getElementById(id);
    if (!input || !input.files.length) continue;
    const file = input.files[0];
    if (file.size > 10 * 1024 * 1024) throw new Error(file.name + " is larger than 10 MB. Please choose a smaller file.");
    const okType = id === "photo"
      ? /^image\/(jpeg|png|webp|gif|heic|heif|avif|bmp)$/i.test(file.type) || /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp)$/i.test(file.name)
      : /^(image\/(jpeg|png|webp|gif|heic|heif|avif|bmp)|application\/pdf)$/i.test(file.type) || /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|pdf)$/i.test(file.name);
    if (!okType) throw new Error(file.name + " is not a supported file. Please use a JPG or PNG photo" + (id === "photo" ? "." : " or a PDF file."));
    const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const path = user.id + "/" + id + "-" + Date.now() + "-" + safe;
    let result = await supabase.storage.from("documents").upload(path, file, { upsert: false, contentType: file.type || undefined });
    if (result.error && isNetworkError(result.error)) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      result = await supabase.storage.from("documents").upload(path, file, { upsert: true, contentType: file.type || undefined });
    }
    if (result.error) throw new Error("Document " + file.name + " could not upload. " + result.error.message);
    paths[id] = path;
  }
  return paths;
}
async function savePhaseForm(supabase, user, kind, editId, existingDocs, submissionId) {
  // Profile saving is helpful but must never block the actual form.
  // A profile error here once stopped the application insert entirely,
  // so the office dashboard stayed empty while WhatsApp still opened.
  try { await saveProfile(supabase, user, kind === "client" ? "client" : "staff", false); } catch (profileError) {}
  // Any edit sends the record back to the office for review. Staff
  // lose the Verified badge until the office approves again, and a
  // client job leaves the New Jobs display until the office opens
  // it again. The marker line stays in the packed text so the admin
  // dashboard shows the edit alert even before the SQL columns run.
  const editedAt = editId ? new Date().toISOString() : undefined;
  const editMarker = editId ? "Edited, office review needed: " + editedAt : "";
  if (kind === "client") {
    const payload = {
      client_id: user.id,
      full_name: (val("first_name") + " " + val("second_name")).trim(),
      first_name: val("first_name"),
      second_name: val("second_name"),
      title: val("service") + " required in " + val("city"),
      role_needed: val("service"),
      description: [val("message"), "Client name: " + (val("first_name") + " " + val("second_name")).trim(),
        "Area: " + val("area"), "Timings: " + val("timings"),
        "Duty type: " + val("duty_type"), "Offered salary: " + val("salary"),
        "Preferred age: " + (val("preferred_age") || "Any age"),
        "Start date: " + (val("start_date") || "Not given"),
        "Mobile: " + val("phone"), "Email: " + val("email"), editMarker].filter(Boolean).join("\n"),
      city: val("city"),
      area: val("area"),
      staff_count: numberOrNull(val("people")) || 1,
      preferred_age_min: val("preferred_age") ? Number(val("preferred_age").split("-")[0]) : null,
      preferred_age_max: val("preferred_age") && val("preferred_age").split("-")[1] ? Number(val("preferred_age").split("-")[1]) : null,
      salary_min: moneyOrNull(val("salary")),
      salary_max: moneyOrNull(val("salary")),
      offered_salary: val("salary"),
      duty_type: val("duty_type"),
      timings: val("timings"),
      start_date: val("start_date") || undefined,
      phone: val("phone"),
      email: val("email"),
      status: editId ? "pending" : "open",
      needs_review: editId ? true : undefined,
      edited_at: editedAt,
      submission_id: editId ? undefined : submissionId
    };
    if (editId) return updateRow(supabase, "client_requirements", editId, "client_id", user.id, payload);
    return writeRow(supabase, "client_requirements", payload, false);
  }
  const payload = {
    applicant_id: user.id,
    full_name: (val("first_name") + " " + val("second_name")).trim(),
    guardian_name: val("guardian_name"),
    date_of_birth: val("date_of_birth") || undefined,
    age: numberOrNull(val("age")),
    cnic: val("cnic"),
    phone: val("phone"),
    email: val("email"),
    city: val("job_city") || val("city"),
    home_city: val("home_city") || undefined,
    job_city: val("job_city") || val("city") || undefined,
    area: val("area"),
    role_applied: val("service"),
    qualifications: val("qualifications"),
    experience: [val("experience"), "Qualifications: " + val("qualifications"),
      val("office_job_name") ? "Office job name: " + val("office_job_name") : "",
      val("duty_preference") ? "Duty preference: " + val("duty_preference") : "",
      "Father or spouse name: " + val("guardian_name"), "Age: " + val("age"),
      "From home city: " + val("home_city"), "Want job in city: " + (val("job_city") || val("city")), "City: " + (val("job_city") || val("city")), "Area: " + val("area"), "Mobile: " + val("phone"),
      "Email: " + val("email"),
      "Guarantor name: " + val("guarantor_name"),
      "Guarantor relation: " + val("guarantor_relation"),
      "Guarantor phone: " + val("guarantor_phone"),
      "Reference introduced by: " + val("reference_name"),
      val("reference_phone") ? "Reference phone: " + val("reference_phone") : "",
      val("location_latitude") ? "Location latitude: " + val("location_latitude") : "",
      val("location_longitude") ? "Location longitude: " + val("location_longitude") : "",
      val("location_accuracy") ? "Location accuracy metres: " + val("location_accuracy") : "",
      val("location_captured_at") ? "Location captured at: " + val("location_captured_at") : "", editMarker].filter(Boolean).join("\n"),
    expected_salary: moneyOrNull(val("expected_salary")),
    office_job_name: val("service") === "Office Staff" ? (val("office_job_name") || undefined) : undefined,
    duty_preference: val("duty_preference") || undefined,
    guarantor_name: val("guarantor_name"),
    guarantor_relation: val("guarantor_relation"),
    guarantor_phone: val("guarantor_phone"),
    reference_name: val("reference_name"),
    reference_phone: val("reference_phone") || undefined,
    location_latitude: val("location_latitude") ? Number(val("location_latitude")) : undefined,
    location_longitude: val("location_longitude") ? Number(val("location_longitude")) : undefined,
    location_accuracy: val("location_accuracy") ? Number(val("location_accuracy")) : undefined,
    location_captured_at: val("location_captured_at") || undefined,
    status: "pending",
    verified_badge: editId ? false : undefined,
    needs_review: editId ? true : undefined,
    edited_at: editedAt,
    submission_id: editId ? undefined : submissionId
  };
  // Save the application row first, then upload documents, then attach
  // the document paths. If an upload fails the office still sees the
  // application, and the person gets a clear error instead of a false
  // success. Existing documents stay attached on edit and resubmit.
  const saved = editId
    ? await updateRow(supabase, "staff_applications", editId, "applicant_id", user.id, payload)
    : await writeRow(supabase, "staff_applications", payload, false);
  const rowId = (saved && saved.id) || editId;
  setStatus("Your application is saved. Uploading your documents privately now. Please keep this page open.");
  const uploaded = await uploadDocuments(supabase, user);
  const docs = { ...(existingDocs || {}), ...uploaded };
  if (rowId && Object.keys(docs).length) {
    await updateRow(supabase, "staff_applications", rowId, "applicant_id", user.id, {
      document_path: Object.values(docs).join(","),
      documents: docs
    });
  }
  return saved;
}



// Warm the sign in connection early. This only opens the connection,
// it sends no code and creates no account.
let authWarmed = false;
function warmAuthConnection() {
  if (authWarmed || !configured) return;
  authWarmed = true;
  try {
    fetch(config.url + "/auth/v1/health", {
      headers: { "apikey": config.anonKey },
    }).catch(() => {});
  } catch (error) {}
}


// Visitor welcome popup. It appears once in a visit for a person who
// is not signed in. Closing it remembers the choice for this visit,
// so public browsing continues without repeated interruption.
function showVisitorWelcomePopup(home) {
  const path = window.location.pathname;
  if (/\/(sign-in|sign-up|account|admin)\//.test(path)) return;
  try {
    if (sessionStorage.getItem("easyHiringVisitorPopupDismissed") === "1") return;
  } catch (error) {}
  if (document.getElementById("visitor-welcome-popup")) return;
  const overlay = document.createElement("div");
  overlay.id = "visitor-welcome-popup";
  overlay.className = "visitor-popup-overlay";
  overlay.innerHTML =
    '<section class="visitor-popup" role="dialog" aria-modal="true" aria-labelledby="visitor-popup-title" aria-describedby="visitor-popup-text">' +
      '<button class="visitor-popup-close" type="button" aria-label="Close welcome message"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg></button>' +
      '<p class="visitor-popup-eyebrow">Welcome to Easy Hiring Pakistan</p>' +
      '<h2 id="visitor-popup-title">Sign up to access more</h2>' +
      '<p id="visitor-popup-text">You can browse our public services, staff status and safe public updates without an account. Sign up to access more jobs, see and hire staff, filter staff profiles and filter jobs for your needs.</p>' +
      '<ul class="visitor-popup-list">' +
        '<li>Looking for work, see more available jobs and apply as staff.</li>' +
        '<li>Looking to hire, see staff profiles and send your hiring need.</li>' +
        '<li>Contact details stay protected through our office.</li>' +
      '</ul>' +
      '<div class="visitor-popup-actions">' +
        '<a class="visitor-popup-signup" href="' + home + 'sign-up/">Sign Up</a>' +
        '<a class="visitor-popup-signin" href="' + home + 'sign-in/">Sign In</a>' +
      '</div>' +
      '<button class="visitor-popup-cancel" type="button">Cancel and browse public content</button>' +
    '</section>';
  const close = () => {
    try { sessionStorage.setItem("easyHiringVisitorPopupDismissed", "1"); } catch (error) {}
    overlay.remove();
    document.body.classList.remove("visitor-popup-open");
  };
  overlay.querySelector(".visitor-popup-close").addEventListener("click", close);
  overlay.querySelector(".visitor-popup-cancel").addEventListener("click", close);
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });
  overlay.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });
  window.setTimeout(() => {
    if (document.getElementById("visitor-welcome-popup")) return;
    document.body.appendChild(overlay);
    document.body.classList.add("visitor-popup-open");
    const closeButton = overlay.querySelector(".visitor-popup-close");
    if (closeButton) closeButton.focus();
  }, 4000);
}

// Header account state on every page.
async function updateHeaderAuth() {
  const box = document.querySelector(".auth-actions");
  if (!box || !configured) return;
  try {
    const supabase = await getClient();
    const user = await currentUser(supabase);
    const home = box.dataset.home || "./";
    if (!user) {
      showVisitorWelcomePopup(home);
      return;
    }
    let role = "";
    try {
      const { data } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
      role = data && data.role;
    } catch (error) {}
    if (!role) { const mr=user.user_metadata && user.user_metadata.role; role = mr==="client"||mr==="staff" ? mr : ""; }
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

// Anonymous online count for the admin panel. Only a random session
// number, signed in state and last seen time are sent. No name,
// email, phone, page address or internet address is sent or stored.
// The admin page marks itself so the office is not counted as a
// visitor. If the database step has not run yet, this fails quietly
// and the website keeps working as normal.
async function presenceHeartbeat() {
  if (!configured || document.visibilityState === "hidden") return;
  try {
    let sessionId = "";
    try { sessionId = sessionStorage.getItem("easyHiringPresenceId") || ""; } catch (error) {}
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      sessionId = window.crypto && crypto.randomUUID
        ? crypto.randomUUID()
        : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
            const r = Math.random() * 16 | 0;
            return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
          });
      try { sessionStorage.setItem("easyHiringPresenceId", sessionId); } catch (error) {}
    }
    let visitorId = "";
    try { visitorId = localStorage.getItem("easyHiringVisitorId") || ""; } catch (error) {}
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(visitorId)) {
      visitorId = window.crypto && crypto.randomUUID ? crypto.randomUUID() : sessionId;
      try { localStorage.setItem("easyHiringVisitorId", visitorId); } catch (error) {}
    }
    let token = config.anonKey;
    try {
      const supabase = await getClient();
      const { data } = await supabase.auth.getSession();
      if (data && data.session && data.session.access_token) token = data.session.access_token;
    } catch (error) {}
    const heartbeat = (name, payload) => fetch(config.url + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: {
        "apikey": config.anonKey,
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload),
      keepalive: true
    });
    const isAdminPage = Boolean(document.getElementById("admin-dashboard"));
    const response = await heartbeat("presence_heartbeat_v2", {
      p_session_id: sessionId,
      p_visitor_id: visitorId,
      p_is_admin_page: isAdminPage
    });
    if (!response.ok) {
      await heartbeat("presence_heartbeat", {
        p_session_id: sessionId,
        p_is_admin_page: isAdminPage
      });
    }
  } catch (error) {}
}
presenceHeartbeat();
setInterval(presenceHeartbeat, 30000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") presenceHeartbeat();
});

// Sign up first, then sign in with the same account. After sign in,
// return to the hire or apply form that sent the person here.
const accountForm = document.getElementById("account-form");
if (accountForm) {
  const signup = accountForm.dataset.accountKind === "signup";
  const params = new URLSearchParams(window.location.search);
  const next = safeNext();
  const roleParam = params.get("role");
  // One sign up form and one sign in form. There is no staff or
  // client choice before the code. A role in the address only marks
  // the matching big card after sign up, and it is a safe fallback
  // when saving the profile after sign in. The saved profile role
  // always wins over this fallback, and admin stays admin.
  const intendedRole = roleParam === "client" || roleParam === "staff"
    ? roleParam
    : next === "apply" ? "staff" : next === "hire" ? "client" : "";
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
      let dest = next ? "../" + next + "/" : "../account/";
      if (!next) {
        try {
          const { data: prof } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
          if (prof && prof.role === "admin") dest = "../admin/";
          // Existing incomplete account returns to its exact form.
          // The form page sends submitted accounts to dashboard.
          else if (prof && prof.role === "staff") dest = "../apply/";
          else if (prof && prof.role === "client") dest = "../hire/";
        } catch (e) {}
      }
      window.location.replace(dest);
    }).catch(() => {});
  }
  warmAuthConnection();
  const emailField = document.getElementById("email");
  if (emailField) emailField.addEventListener("focus", warmAuthConnection, { once: true });
  const codeField = document.getElementById("verification_code");
  if (codeField) codeField.addEventListener("input", () => {
    codeField.value = codeField.value.replace(/\D/g, "").slice(0, 6);
    if (codeSent && codeField.value.length === 6 && !busy && !completed) {
      accountForm.requestSubmit();
    }
  });
  const phoneInput = document.getElementById("phone");
  if (phoneInput) phoneInput.addEventListener("input", () => {
    phoneInput.value = normalizePhone(phoneInput.value);
  });
  let codeSent = false;
  let codeSentTo = "";
  let busy = false;
  let completed = false;
  let verifiedSignup = null;
  // After the sign up code is checked and the account is created,
  // one tap on a big card saves staff or client in the profile.
  // Sign in later needs no choice because this saved role is read.
  accountForm.querySelectorAll(".role-card").forEach((card) => {
    card.addEventListener("click", async () => {
      if (!verifiedSignup || busy) return;
      const role = card.dataset.role === "staff" ? "staff" : "client";
      // Phone is checked again here for both client and staff, so
      // sign up can never complete with the number missing or
      // cleared after the code was sent.
      normalizePhoneField("phone");
      if (!validPakistanMobile(val("phone"))) {
        setStatus("Mobile number is compulsory. Please write your mobile number like 0300-1234567, then tap your card again.");
        const phoneEl = document.getElementById("phone");
        if (phoneEl) { phoneEl.focus(); phoneEl.scrollIntoView({ behavior: "smooth", block: "center" }); }
        return;
      }
      busy = true;
      accountForm.querySelectorAll(".role-card").forEach((item) => { item.disabled = true; });
      setStatus(role === "staff"
        ? "Saving your choice. Your job form is opening now."
        : "Saving your choice. Your hiring form is opening now.");
      const { supabase, user, email } = verifiedSignup;
      try {
        const savedProfile = await saveProfile(supabase, user, role, true);
        if (!savedProfile || !validPakistanMobile(savedProfile.phone)) {
          throw new Error("Mobile number could not be saved.");
        }
      } catch (profileError) {
        // Never finish sign up on a failed profile save. Stay on
        // this page, show the reason and let the person tap again.
        busy = false;
        accountForm.querySelectorAll(".role-card").forEach((item) => { item.disabled = false; });
        setStatus("Your mobile number and choice could not be saved. Please check your mobile number like 0300-1234567 and tap your card again.");
        return;
      }
      sessionStorage.removeItem("easyHiringAccountEmail");
      // The code check already created a signed in session, so the
      // exact form opens now. Signing out here sent new people back
      // to sign in with no form, which looked like sign up failed.
      const formNext = role === "staff" ? "apply" : "hire";
      window.location.replace("../" + formNext + "/");
    });
  });
  accountForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || completed) return;
    normalizePhoneField("phone");
    if (signup && !validPakistanMobile(val("phone"))) {
      setStatus("Mobile number is compulsory. Please write your mobile number like 0300-1234567 before we send your email code.");
      const phoneEl = document.getElementById("phone");
      if (phoneEl) { phoneEl.focus(); phoneEl.scrollIntoView({ behavior: "smooth", block: "center" }); }
      return;
    }
    if (!accountForm.checkValidity()) { accountForm.reportValidity(); return; }
    const role = intendedRole || undefined;
    const email = val("email").toLowerCase();
    if (codeSent && codeSentTo && email !== codeSentTo) codeSent = false;
    if (!configured) {
      setStatus("Email code setup is being finished, so no code was sent yet. Please try again shortly.");
      return;
    }
    const submit = accountForm.querySelector('button[type="submit"]');
    busy = true;
    submit.disabled = true;
    submit.setAttribute("aria-busy", "true");
    accountForm.setAttribute("aria-busy", "true");
    try {
      if (!codeSent) {
        // Immediate loading state, then the direct request goes out
        // without waiting for library or session setup first.
        submit.textContent = "Sending your code";
        setStatus("Sending your code to " + email + " now. Please keep this page open.");
        let supabase = null;
        try { supabase = await Promise.race([
          getClient(),
          new Promise((resolve) => setTimeout(() => resolve(null), 150))
        ]); } catch (clientError) { supabase = null; }
        await sendOtp(supabase, email, role, signup);
        codeSent = true;
        codeSentTo = email;
        const code = document.getElementById("verification_code");
        if (code) { code.disabled = false; code.required = true; code.value = ""; code.focus(); }
        submit.textContent = signup ? "Verify Code and Create Account" : "Verify Code and Sign In";
        setStatus("Code sent to " + email + ". Check your inbox, spam and promotions, then write the newest six digit code. It checks itself when all six digits are written.");
      } else {
        const supabase = await getClient();
        submit.textContent = "Checking your code";
        setStatus("Checking your code now. Please keep this page open.");
        const user = await verifyOtp(supabase, email, val("verification_code"), signup);
        completed = true;
        // Profile saving must never turn a successful sign in into an error.
        // The saved role is not forced here. Sign up saves it from the
        // big card tap below, and sign in keeps the role already saved.
        try { await saveProfile(supabase, user, role, false); } catch (profileError) {}
        if (signup) {
          verifiedSignup = { supabase, user, email };
          const choice = document.getElementById("role-choice");
          submit.hidden = true;
          if (choice) {
            choice.hidden = false;
            choice.scrollIntoView({ behavior: "smooth", block: "center" });
            const firstCard = choice.querySelector(".role-card");
            if (firstCard) firstCard.focus({ preventScroll: true });
          }
          busy = false;
          setStatus("Account created. Now tap one big card. Tap the job card if you need work, or tap the staff card if you want to hire staff.");
        } else {
          sessionStorage.removeItem("easyHiringAccountEmail");
          setStatus("Signed in. Taking you back to your form.");
          let dest = next ? "../" + next + "/" : "../account/";
          if (!next) {
            try {
              const { data: prof } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
              if (prof && prof.role === "admin") dest = "../admin/";
              else if (prof && (prof.role === "staff" || prof.role === "client")) {
                const table = prof.role === "staff" ? "staff_applications" : "client_requirements";
                const owner = prof.role === "staff" ? "applicant_id" : "client_id";
                const { data: rows } = await supabase.from(table).select("id").eq(owner, user.id).limit(1);
                if (!rows || !rows.length) dest = prof.role === "staff" ? "../apply/" : "../hire/";
              } else dest = "../sign-up/";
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
      } else if (/rate limit|too many|429|over_email_send_rate_limit/i.test(message + " " + ((error && error.code) || ""))) {
        setStatus("Too many codes were requested in a short time. Please wait a few minutes, check your inbox, spam and promotions for the newest code, then try again.");
      } else if (/invalid.*email|email.*invalid|unable to validate email/i.test(message)) {
        setStatus("Please check the email address and write it correctly, then tap the button again.");
      } else if (isNetworkError(error)) {
        setStatus("Your internet stopped the code request. We tried again automatically. Please turn off any VPN, switch between WiFi and mobile data, then tap the button again. If it still does not work, message our office on WhatsApp and we will help you.");
      } else if (!signup && /not found|signups not allowed/i.test(message)) {
        setStatus("This email does not have an account yet. Please sign up first, then sign in with the same account.");
      } else {
        setStatus("Something did not work. Please try again. " + message);
      }
    } finally {
      busy = false;
      submit.removeAttribute("aria-busy");
      accountForm.removeAttribute("aria-busy");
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
  // Office Staff applicants name the exact office job, such as Data
  // Analyst or Receptionist, and the experience box then asks for
  // that job experience. Other categories never see the field.
  function syncOfficeJobField() {
    const service = document.getElementById("service");
    const wrap = document.getElementById("office-job-field");
    const select = document.getElementById("office_job_name");
    const experience = document.getElementById("experience");
    if (!service || !wrap || !select) return;
    const isOffice = kind === "staff" && service.value === "Office Staff";
    wrap.hidden = !isOffice;
    select.required = isOffice;
    if (!isOffice) select.value = "";
    if (experience) experience.placeholder = isOffice
      ? "Write your office job experience, for example data work, reception work, computer skills, software used and years of experience"
      : "Write your work experience, duties handled and years of experience";
  }
  const serviceEl = document.getElementById("service");
  if (serviceEl) serviceEl.addEventListener("change", syncOfficeJobField);
  syncOfficeJobField();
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
    if (profile.role && profile.role !== "admin" && profile.role !== role) {
      window.location.replace(profile.role === "staff" ? "../apply/" : "../hire/");
      return;
    }
    const fill = (id, value) => {
      const el = document.getElementById(id);
      if (el && value && !el.value) el.value = value;
    };
    fill("email", user.email || profile.email);
    fill("first_name", profile.first_name || meta.first_name);
    fill("second_name", profile.second_name || meta.second_name);
    fill("phone", profile.phone);
    fill("city", profile.city || meta.city); fill("job_city", profile.city || meta.city);
    fill("area", profile.area || meta.area);
    const editId = new URLSearchParams(window.location.search).get("edit");
    if (!editId) {
      // A submitted form must not come again as a blank form. The
      // dashboard shows its status, with edit as a separate tap.
      try {
        const table = kind === "client" ? "client_requirements" : "staff_applications";
        const owner = kind === "client" ? "client_id" : "applicant_id";
        const { data: existingRows } = await supabase.from(table).select("id").eq(owner, user.id).limit(1);
        if (existingRows && existingRows.length) {
          window.location.replace("../account/");
          return;
        }
      } catch (error) {}
    }
    if (editId) {
      const table = kind === "client" ? "client_requirements" : "staff_applications";
      const owner = kind === "client" ? "client_id" : "applicant_id";
      const { data: row, error: editError } = await supabase.from(table).select("*").eq("id", editId).eq(owner, user.id).maybeSingle();
      if (editError || !row) { window.location.replace("../account/"); return; }
      if (row) {
        phaseForm.dataset.editId = editId;
        const set = (id, value) => {
          const el = document.getElementById(id);
          if (!el || value == null || value === "") return;
          if (el.tagName === "SELECT" && ![...el.options].some((o) => o.value === String(value))) {
            const option = document.createElement("option");
            option.value = String(value); option.textContent = String(value);
            el.appendChild(option);
          }
          el.value = value;
        };
        const packed = (text, labelText) => {
          const line = String(text || "").split("\n").find((l) => l.startsWith(labelText + ":"));
          return line ? line.slice(labelText.length + 1).trim() : "";
        };
        if (kind === "client") {
          const clientNames = String(row.full_name || packed(row.description, "Client name") || "").split(" ");
          set("first_name", row.first_name || clientNames[0]);
          set("second_name", row.second_name || clientNames.slice(1).join(" "));
          set("service", row.role_needed); set("duty_type", row.duty_type || row.employment_type);
          set("timings", row.timings || packed(row.description, "Timings"));
          set("salary", row.offered_salary || row.salary_min || packed(row.description, "Offered salary"));
          set("start_date", row.start_date || packed(row.description, "Start date"));
          set("people", row.staff_count);
          set("preferred_age", row.preferred_age_min ? String(row.preferred_age_min) + "-" + (row.preferred_age_max || "") : (packed(row.description, "Preferred age") === "Any age" ? "" : packed(row.description, "Preferred age"))); set("city", row.city); set("area", row.area || packed(row.description, "Area"));
          set("phone", row.phone || packed(row.description, "Mobile"));
          set("message", String(row.description || "").split(/\n(Client name|Area):/)[0]);
        } else {
          const names = String(row.full_name || "").split(" ");
          set("first_name", names[0]); set("second_name", names.slice(1).join(" "));
          set("guardian_name", row.guardian_name || packed(row.experience, "Father or spouse name"));
          set("date_of_birth", row.date_of_birth ? String(row.date_of_birth).slice(0, 10) : ""); set("age", row.age || packed(row.experience, "Age"));
          set("cnic", row.cnic); set("phone", row.phone || packed(row.experience, "Mobile"));
          set("home_city", row.home_city || packed(row.experience, "From home city")); set("job_city", row.job_city || packed(row.experience, "Want job in city") || row.city); set("city", row.city); set("area", row.area || packed(row.experience, "Area"));
          set("service", row.role_applied); set("expected_salary", row.expected_salary);
          set("office_job_name", row.office_job_name || packed(row.experience, "Office job name"));
          set("duty_preference", row.duty_preference || packed(row.experience, "Duty preference"));
          syncOfficeJobField();
          set("office_job_name", row.office_job_name || packed(row.experience, "Office job name"));
          set("qualifications", row.qualifications || packed(row.experience, "Qualifications"));
          set("guarantor_name", row.guarantor_name || packed(row.experience, "Guarantor name"));
          set("guarantor_relation", row.guarantor_relation || packed(row.experience, "Guarantor relation"));
          set("guarantor_phone", row.guarantor_phone || packed(row.experience, "Guarantor phone"));
          set("reference_name", row.reference_name || packed(row.experience, "Reference introduced by"));
          set("reference_phone", row.reference_phone || packed(row.experience, "Reference phone"));
          set("location_latitude", row.location_latitude || packed(row.experience, "Location latitude"));
          set("location_longitude", row.location_longitude || packed(row.experience, "Location longitude"));
          set("location_accuracy", row.location_accuracy || packed(row.experience, "Location accuracy metres"));
          set("location_captured_at", row.location_captured_at || packed(row.experience, "Location captured at"));
          if (val("location_latitude") && val("location_longitude")) {
            const lc = document.getElementById("location_consent");
            if (lc) lc.checked = true;
            const ls = document.getElementById("location_status");
            if (ls) ls.textContent = "Current location already saved for private office verification. Tap the location button only if you want to update it.";
          }
          set("experience", String(row.experience || "").split("\nQualifications:")[0]);
          let docs = row.documents;
          if (typeof docs === "string") { try { docs = JSON.parse(docs); } catch (e) { docs = null; } }
          if (!docs && row.document_path) {
            docs = {};
            String(row.document_path).split(",").forEach((path) => {
              const key = ["cnic_front", "cnic_back", "photo", "electricity_bill", "driving_licence", "police_certificate"].find((k) => path.includes(k));
              if (key) docs[key] = path.trim();
            });
          }
          phaseForm.dataset.existingDocs = JSON.stringify(docs || {});
          ["cnic_front", "cnic_back", "photo", "electricity_bill"].forEach((id) => {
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
        setStatus(kind === "client"
          ? "You are editing your requirement. After saving, it will go to our office for review and will show on New Jobs again only after the office approves it."
          : "You are editing your profile. After saving, your profile will go to our office for review. The Approved and Verified badge will be removed until the office approves your profile again.");
      }
    }
    if (gate) gate.hidden = true;
phaseForm.hidden = false;
  }).catch((error) => {
    if (isNetworkError(error)) {
      // A slow connection is not a signed out account. Sending the
      // person to sign up here created a confusing loop on mobile.
      if (gate) gate.textContent = "Account check is taking long on this connection. Please check your internet and refresh this page. Your account is not signed out by this message.";
      return;
    }
    if (gate) gate.textContent = "Account check did not work. Please sign up first, then sign in with the same account.";
    window.location.replace(accountPath("sign-up", next, role));
  });

  let submitting = false;
  phaseForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    // Clear checks first, with the reason shown on the page. A silent
    // browser validation bubble on a file or consent field once made
    // submit look like it did nothing at all.
    const fail = (message, id) => {
      setStatus(message);
      const el = id && document.getElementById(id);
      if (el) { el.focus(); el.scrollIntoView({ behavior: "smooth", block: "center" }); }
    };
    normalizePhoneField("phone");
    normalizePhoneField("guarantor_phone");
    normalizePhoneField("reference_phone");
    let existingDocs = {};
    try { existingDocs = JSON.parse(phaseForm.dataset.existingDocs || "{}"); } catch (e) {}
    if (kind === "staff") {
      const dob = document.getElementById("date_of_birth");
      const age = document.getElementById("age");
      if (dob && dob.value && age && !age.value) {
        const birth = new Date(dob.value + "T00:00:00");
        const today = new Date();
        let years = today.getFullYear() - birth.getFullYear();
        if (today.getMonth() < birth.getMonth() || (today.getMonth() === birth.getMonth() && today.getDate() < birth.getDate())) years--;
        age.value = years >= 0 ? years : "";
      }
      if (age && age.value && (Number(age.value) < 18 || Number(age.value) > 70)) {
        fail("Please check date of birth. Age must be between 18 and 70 for this form.", "date_of_birth");
        return;
      }
      if (!/^03[0-9]{2}-[0-9]{7}$/.test(val("phone"))) { fail("Please write your mobile number like 0300-1234567.", "phone"); return; }
      if (!/^[0-9]{5}-[0-9]{7}-[0-9]$/.test(val("cnic"))) { fail("Please write the full CNIC number. Dashes are added automatically.", "cnic"); return; }
      if (!val("guarantor_name")) { fail("Please write the guarantor name.", "guarantor_name"); return; }
      if (!val("guarantor_relation")) { fail("Please write your relation with the guarantor.", "guarantor_relation"); return; }
      if (!/^03[0-9]{2}-[0-9]{7}$/.test(val("guarantor_phone"))) { fail("Please write the guarantor phone number like 0300-1234567.", "guarantor_phone"); return; }
      if (!val("reference_name")) { fail("Please write who introduced you in the Reference section.", "reference_name"); return; }
      if (val("reference_phone") && !/^03[0-9]{2}-[0-9]{7}$/.test(val("reference_phone"))) { fail("Please write the reference phone number like 0300-1234567, or leave it empty.", "reference_phone"); return; }
      for (const [id, labelText] of [["cnic_front", "CNIC front side"], ["cnic_back", "CNIC back side"], ["photo", "recent photo"], ["electricity_bill", "house electricity bill"]]) {
        const input = document.getElementById(id);
        if ((!input || !input.files.length) && !existingDocs[id]) {
          fail("Please choose your " + labelText + " file before submitting.", id);
          return;
        }
        if (input && input.files.length && input.files[0].size > 10 * 1024 * 1024) {
          fail(input.files[0].name + " is larger than 10 MB. Please choose a smaller file.", id);
          return;
        }
      }
      if (val("service") === "Office Staff" && !val("office_job_name")) { fail("Please choose your office job name, for example Data Analyst or Receptionist.", "office_job_name"); return; }
      if (!val("duty_preference")) { fail("Please choose duty preference, live in 24 hours or 12 hours duty.", "duty_preference"); return; }
      const expected = moneyOrNull(val("expected_salary"));
      if (!expected || expected < 5000 || expected > 2000000) { fail("Please write expected salary in numbers, for example 50000.", "expected_salary"); return; }
      for (const id of ["driving_licence", "police_certificate"]) {
        const input = document.getElementById(id);
        if (input && input.files.length && input.files[0].size > 10 * 1024 * 1024) {
          fail(input.files[0].name + " is larger than 10 MB. Please choose a smaller file.", id);
          return;
        }
      }
      const consent = document.getElementById("consent");
      if (consent && !consent.checked) { fail("Please tick the confirmation box before submitting.", "consent"); return; }
    } else {
      if (!/^03[0-9]{2}-[0-9]{7}$/.test(val("phone"))) {
        fail("Please write your mobile number like 0300-1234567.", "phone");
        return;
      }
      const offered = moneyOrNull(val("salary"));
      if (!offered || offered < 5000 || offered > 2000000) {
        fail("Please write the offered salary in numbers, for example 50000.", "salary");
        return;
      }
      const people = Number(val("people") || 1);
      if (!Number.isInteger(people) || people < 1 || people > 20) {
        fail("Please write number of staff needed between 1 and 20.", "people");
        return;
      }
      if (val("start_date")) {
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const start = new Date(val("start_date") + "T00:00:00");
        const twoYears = new Date(today); twoYears.setFullYear(twoYears.getFullYear() + 2);
        if (start < today || start > twoYears) {
          fail("Please choose a start date from today onwards, within the next two years.", "start_date");
          return;
        }
      }
    }
    if (!phaseForm.checkValidity()) {
      const invalid = phaseForm.querySelector(":invalid");
      const labelEl = invalid && invalid.id ? phaseForm.querySelector('label[for="' + invalid.id + '"]') : null;
      fail("Please complete this field before submitting" + (labelEl ? ", " + labelEl.textContent.replace(/\s*\*\s*$/, "").trim() : "") + ".", invalid && invalid.id);
      phaseForm.reportValidity();
      return;
    }
    const submit = phaseForm.querySelector('button[type="submit"]');
    const originalText = submit.textContent;
    submitting = true;
    const whatsappTab = window.open("", "_blank");
    if (!phaseForm.dataset.submissionId) {
      phaseForm.dataset.submissionId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() :
        "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
          const r = Math.random() * 16 | 0;
          return (c === "x" ? r : (r & 0x3 | 0x8)).toString(16);
        });
    }
    submit.disabled = true;
    submit.textContent = "Saving your form";
    setStatus("Saving your form in your account. Please keep this page open.");
    let auth = null;
    const longTimer = setTimeout(() => {
      setStatus("Saving is taking longer than usual. Please keep this page open and do not tap again. Your form is still being saved.");
    }, 20000);
    try {
      auth = await requireSignedIn();
      if (!auth) {
        clearTimeout(longTimer);
        if (whatsappTab && !whatsappTab.closed) { try { whatsappTab.close(); } catch (e) {} }
        return;
      }
      if (kind === "staff") {
        const lc = document.getElementById("location_consent");
        if (lc && lc.checked && !val("location_latitude") && navigator.geolocation) {
          setStatus("Getting your current location for private office verification. Please allow permission if your phone asks.");
          await new Promise((resolve) => {
            navigator.geolocation.getCurrentPosition((pos) => {
              const setHidden = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
              setHidden("location_latitude", pos.coords.latitude.toFixed(6));
              setHidden("location_longitude", pos.coords.longitude.toFixed(6));
              setHidden("location_accuracy", Math.round(pos.coords.accuracy || 0));
              setHidden("location_captured_at", new Date(pos.timestamp || Date.now()).toISOString());
              resolve();
            }, () => resolve(), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
          });
        }
      }
      await savePhaseForm(auth.supabase, auth.user, kind, phaseForm.dataset.editId || "", existingDocs, phaseForm.dataset.submissionId);
      clearTimeout(longTimer);
      const opened = openWhatsApp(kind, whatsappTab);
      if (opened) {
        setStatus("Saved in your account. WhatsApp is opening so our office also receives your message. Taking you to your dashboard.");
        setTimeout(() => { window.location.href = "../account/?submitted=1"; }, 900);
      } else {
        const statusEl = document.getElementById("form-status");
        setStatus("Saved in your account. Your browser blocked WhatsApp opening by itself. Tap the WhatsApp button below, then go to your dashboard.");
        if (statusEl) {
          const link = document.createElement("a");
          link.href = whatsappUrl(kind);
          link.target = "_blank";
          link.rel = "noopener";
          link.className = "btn";
          link.textContent = "Send on WhatsApp";
          link.style.display = "block";
          link.style.marginTop = "14px";
          link.style.textAlign = "center";
          statusEl.appendChild(link);
          const dash = document.createElement("a");
          dash.href = "../account/?submitted=1";
          dash.className = "btn alt";
          dash.textContent = "Go to my dashboard";
          dash.style.display = "block";
          dash.style.marginTop = "10px";
          dash.style.textAlign = "center";
          statusEl.appendChild(dash);
          statusEl.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    } catch (error) {
      clearTimeout(longTimer);
      if (whatsappTab && !whatsappTab.closed) { try { whatsappTab.close(); } catch (e) {} }
      if (!auth) {
        setStatus("Please sign in with the same account to continue. Your filled form details are still on this page after sign in.");
        window.location.replace(accountPath("sign-in", next, role));
        return;
      }
      // WhatsApp must not open on failure. Opening it made a failed
      // save look submitted while the office dashboard stayed empty.
      setStatus("Your form could not be saved yet, so it has not been submitted. " + ((error && error.message) || "Please try again.") + " Please check your internet and tap the button again. Your details and chosen files stay on this page.");
      const statusEl = document.getElementById("form-status");
      if (statusEl) statusEl.scrollIntoView({ behavior: "smooth", block: "center" });
    } finally {
      submitting = false;
      submit.disabled = false;
      submit.textContent = originalText;
    }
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
  let profilesError = null;
  const STATUSES = { client: ["open", "pending", "reviewing", "contacted", "shortlisted", "matched", "placed", "closed"], staff: ["pending", "reviewing", "contacted", "shortlisted", "approved", "rejected", "blacklisted", "placed", "closed"] };
  const DOC_LABELS = { cnic_front: "CNIC front", cnic_back: "CNIC back", photo: "Photo", electricity_bill: "Electricity bill", driving_licence: "Driving licence", police_certificate: "Police character certificate" };
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const label = (k) => ({home_city:"From home city",job_city:"Want job in city"}[k] || k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()));
  const statusLabel = (st) => st === "placed" ? "Hired" : label(st);
  const show = (v) => {
    if (v == null || v === "") return "";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  };
  function docPaths(row) {
    const out = [];
    const add = (name, path) => {
      if (typeof path !== "string") return;
      const clean = path.trim();
      if (clean && !out.some((d) => d.path === clean)) out.push({ name, path: clean });
    };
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
    // Full name already carries first and second name, and the two
    // preferred age limits read as one line, so the split columns
    // never repeat in the admin card or the PDF record.
    const skip = new Set(["id", "client_id", "applicant_id", "requirement_id", "documents", "document_path", "status", "created_at", "updated_at", "verified_badge", "first_name", "second_name", "preferred_age_min", "preferred_age_max", "submission_id", "needs_review", "edited_at"]);
    const packedBackup = {
      "Client name": row.full_name || row.first_name, "Area": row.area, "Timings": row.timings,
      "Duty type": row.duty_type, "Offered salary": row.offered_salary || row.salary_min,
      "Preferred age": row.preferred_age_min || row.preferred_age_max, "Start date": row.start_date,
      "Mobile": row.phone, "Email": row.email
    };
    const cleanDescription = (value) => String(value).split("\n").filter((line) => !line.startsWith("Edited, office review needed:")).filter((line) => {
      const match = line.match(/^([^:]+):/);
      return !(match && packedBackup[match[1].trim()]);
    }).join("\n").trim();
    const fields = Object.entries(row)
      .filter(([k, v]) => !skip.has(k) && show(v))
      .filter(([k]) => !(k === "employment_type" && row.duty_type))
      .filter(([k]) => !(k === "city" && (row.job_city || kind === "staff")))
      .filter(([k]) => !((k === "salary_min" || k === "salary_max") && row.offered_salary))
      .map(([k, v]) => k === "description" ? ["Requirement", cleanDescription(v)] : [label(k), show(v)])
      .filter(([, v]) => v.trim() !== "");
    const fullName = row.full_name || [row.first_name, row.second_name].filter(Boolean).join(" ");
    if (fullName && !fields.some(([k]) => k === "Full Name")) fields.unshift(["Full Name", fullName]);
    if (kind === "staff") {
      const packedStaff = (t) => { const l = String(row.experience || "").split("\n").find((x) => x.startsWith(t + ":")); return l ? l.slice(t.length + 1).trim() : ""; };
      const homeCity = row.home_city || packedStaff("From home city");
      const jobCity = row.job_city || packedStaff("Want job in city") || row.city;
      if (homeCity && !fields.some(([k]) => k === "From home city")) fields.splice(1, 0, ["From home city", homeCity]);
      if (jobCity && !fields.some(([k]) => k === "Want job in city")) fields.splice(homeCity ? 2 : 1, 0, ["Want job in city", jobCity]);
      const refName = row.reference_name || packedStaff("Reference introduced by");
      const refPhone = row.reference_phone || packedStaff("Reference phone");
      if (refName && !fields.some(([k]) => k === "Reference Name")) fields.push(["Reference, introduced by", refName]);
      if (refPhone && !fields.some(([k]) => k === "Reference Phone")) fields.push(["Reference phone", refPhone]);
      const expField = fields.find(([k]) => k === "Experience");
      if (expField) expField[1] = String(row.experience || "").split("\nQualifications:")[0].trim();
    }
    const packedAge = String(row.description || "").split("\n").find((line) => line.startsWith("Preferred age:"));
    const preferredAge = row.preferred_age_min && row.preferred_age_max
      ? row.preferred_age_min + " to " + row.preferred_age_max + " years"
      : row.preferred_age_min ? row.preferred_age_min + " years and above"
      : row.preferred_age_max ? "Up to " + row.preferred_age_max + " years"
      : packedAge && packedAge.slice("Preferred age:".length).trim() === "Any age" ? "Any age" : "";
    if (preferredAge) {
      const salaryIndex = fields.findIndex(([k]) => k === "Offered Salary");
      fields.splice(salaryIndex >= 0 ? salaryIndex + 1 : fields.length, 0, ["Preferred age", preferredAge]);
    }
    if (kind === "staff" && row.location_latitude && row.location_longitude) {
      fields.push(["Current location map", "https://www.google.com/maps?q=" + row.location_latitude + "," + row.location_longitude]);
    }
    const p = profileFor(row, kind);
    [["Account name", p.full_name], ["Account email", p.email], ["Account phone", p.phone], ["Account city", p.city], ["Account area", p.area]]
      .forEach(([k, v]) => { if (v && !fields.some((f) => f[1] === String(v))) fields.push([k, String(v)]); });
    return fields;
  }
  function matches(row, kind, q) {
    if (!q) return true;
    return JSON.stringify(row).toLowerCase().includes(q) || JSON.stringify(profileFor(row, kind)).toLowerCase().includes(q);
  }

  function employeeId(row) {
    const src = String(row.id || row.applicant_id || titleFor(row, "staff"));
    let h = 0;
    for (let i = 0; i < src.length; i++) h = ((h * 31) + src.charCodeAt(i)) >>> 0;
    return "EHP-" + String(100000 + (h % 900000));
  }
  function pvcData(row) {
    const packed = (t) => { const l = String(row.experience || "").split("\n").find((x) => x.startsWith(t + ":")); return l ? l.slice(t.length + 1).trim() : ""; };
    const status = row.status || "pending";
    const badge = row.verified_badge && ["approved", "placed"].includes(status)
      ? { text: "Verified Staff", cls: "" }
      : ["approved", "placed"].includes(status)
        ? { text: "Approved Profile", cls: " amber" }
        : { text: statusLabel(status) + ", not verified", cls: " grey" };
    return {
      name: titleFor(row, "staff"),
      category: [row.role_applied, row.office_job_name || packed("Office job name")].filter(Boolean).join(", ") || "Staff",
      guardian: row.guardian_name || packed("Father or spouse name") || "Not given",
      cnic: row.cnic || "Not given",
      id: employeeId(row),
      badge
    };
  }
  function pvcPreview(row, index) {
    const d = pvcData(row);
    const field = (labelText, value) => '<div class="pvc-field"><small>' + esc(labelText) + "</small><b>" + esc(value) + "</b></div>";
    return '<div class="pvc-wrap" data-pvc-box="' + index + '" hidden>' +
      '<p class="pvc-note">Private employee PVC card preview. Office use only. The photo loads through a private signed link and the card is never shown publicly.</p>' +
      '<div class="pvc-sides">' +
      '<div class="pvc-card" aria-label="Employee card front"><div class="pvc-head"><img src="../images/logo.png" alt="Easy Hiring Pakistan logo" title="Easy Hiring Pakistan logo"><div><strong>EASY HIRING PAKISTAN</strong><span>EMPLOYEE CARD</span></div></div>' +
      '<div class="pvc-body"><div class="pvc-left"><div class="pvc-photo" data-pvc-photo="' + index + '">Photo loading</div><span class="pvc-badge' + d.badge.cls + '">✓ ' + esc(d.badge.text) + '</span></div><div class="pvc-fields">' +
      field("Employee Name", d.name) + field("Job Category", d.category) + field("Father / Husband Name", d.guardian) + field("CNIC", d.cnic) + field("Employee ID", d.id) +
      "</div></div></div>" +
      '<div class="pvc-card pvc-back" aria-label="Employee card back"><img class="pvc-logo" src="../images/logo.png" alt="Easy Hiring Pakistan logo" title="Easy Hiring Pakistan logo"><h4>EASY HIRING PAKISTAN</h4>' +
      '<span class="pvc-badge' + d.badge.cls + '">✓ ' + esc(d.badge.text.toUpperCase()) + "</span>" +
      '<div class="pvc-back-lines"><div><b>Employee ID:</b> ' + esc(d.id) + '</div><div><b>Office Address:</b> Office No 5, Sardar Arcade, G 11 Markaz, Islamabad</div><div><b>WhatsApp:</b> 0335 855 3964</div><div><b>HR Email:</b> hr@easyhiringpakistan.com</div><div>If found, please return to Easy Hiring Pakistan.</div></div>' +
      '<div class="pvc-sign"><img src="../images/authorized-signature.png?v=jan01" alt="Authorized signature" title="Authorized signature"><i></i>Authorized Signature</div></div>' +
      "</div>" +
      '<div class="pvc-actions"><button type="button" data-pvc-download="front:' + index + '">Download front JPG</button><button type="button" data-pvc-download="back:' + index + '">Download back JPG</button><button type="button" data-pvc-print="' + index + '">Print PVC card</button></div>' +
      "</div>";
  }
  const pvcPhotoUrls = {};
  async function loadPvcPhoto(row, index, article) {
    const box = (article || adminDashboard).querySelector('[data-pvc-photo="' + index + '"]');
    if (!box || box.dataset.loaded) return;
    delete pvcPhotoUrls[index];
    box.dataset.loaded = "1";
    const photo = docPaths(row).find((d) => d.name === "Photo");
    if (!photo) { delete pvcPhotoUrls[index]; box.textContent = "No photo uploaded"; return; }
    try {
      const { data, error } = await supabase.storage.from("documents").createSignedUrl(photo.path, 3600);
      if (error || !data || !data.signedUrl) throw new Error("photo");
      const response = await fetch(data.signedUrl);
      if (!response.ok) throw new Error("photo");
      const blob = await response.blob();
      if (!/^image\//.test(blob.type)) throw new Error("photo");
      const url = URL.createObjectURL(blob);
      pvcPhotoUrls[index] = url;
      box.innerHTML = '<img alt="Employee photo" title="Employee photo">';
      box.querySelector("img").src = url;
    } catch (e) { delete pvcPhotoUrls[index]; box.textContent = "Photo could not load"; }
  }
  function loadImage(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }
  async function drawPvcCard(row, index, side) {
    const d = pvcData(row);
    const W = 1011, H = 638;
    const canvas = document.createElement("canvas");
    canvas.width = W; canvas.height = H;
    const x = canvas.getContext("2d");
    const navy = "#062544", ink = "#0b1f33", cyan = "#0ea5c6";
    x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H);
    const [logo, signature] = await Promise.all([
      loadImage("../images/logo.png"),
      side === "back" ? loadImage("../images/authorized-signature.png?v=jan01") : Promise.resolve(null)
    ]);
    if (side === "back" && !signature) throw new Error("Authorized signature could not load. Please refresh admin and try again.");
    const fit = (text, maxWidth, start, weight) => {
      let size = start;
      x.font = weight + " " + size + "px Arial, sans-serif";
      while (size > 17 && x.measureText(text).width > maxWidth) { size -= 2; x.font = weight + " " + size + "px Arial, sans-serif"; }
      return size;
    };
    const badgeColor = d.badge.cls.includes("amber") ? "#f59e0b" : d.badge.cls.includes("grey") ? "#64748b" : "#0e9bb5";
    const drawBadge = (cx, cy, dark) => {
      const text = "✓ " + (dark ? d.badge.text.toUpperCase() : d.badge.text);
      x.font = "900 27px Arial, sans-serif";
      const w = x.measureText(text).width + 52;
      x.fillStyle = dark ? navy : badgeColor;
      x.beginPath(); x.roundRect(cx - w / 2, cy - 27, w, 54, 27); x.fill();
      x.fillStyle = dark || badgeColor !== "#f59e0b" ? "#ffffff" : "#422006";
      x.textAlign = "center"; x.textBaseline = "middle";
      x.fillText(text, cx, cy + 1);
      x.textAlign = "left"; x.textBaseline = "alphabetic";
    };
    if (side === "front") {
      x.fillStyle = navy; x.fillRect(0, 0, W, 118);
      x.fillStyle = cyan; x.fillRect(0, 118, W, 8);
      if (logo) x.drawImage(logo, 42, 14, 92, 92);
      x.fillStyle = "#ffffff"; fit("EASY HIRING PAKISTAN", 820, 52, "900");
      x.fillText("EASY HIRING PAKISTAN", 158, 62);
      x.fillStyle = "#9fd8ef"; x.font = "800 24px Arial, sans-serif";
      x.fillText("E M P L O Y E E   C A R D", 160, 98);
      // photo box
      const px = 46, py = 158, pw = 252, ph = 356;
      x.fillStyle = "#eef5fa"; x.beginPath(); x.roundRect(px, py, pw, ph, 18); x.fill();
      x.strokeStyle = navy; x.lineWidth = 4; x.stroke();
      let drewPhoto = false;
      if (pvcPhotoUrls[index]) {
        const photo = await loadImage(pvcPhotoUrls[index]);
        if (photo) {
          x.save(); x.beginPath(); x.roundRect(px, py, pw, ph, 18); x.clip();
          const scale = Math.max(pw / photo.width, ph / photo.height);
          const dw = photo.width * scale, dh = photo.height * scale;
          x.drawImage(photo, px + (pw - dw) / 2, py + (ph - dh) / 2, dw, dh);
          x.restore(); drewPhoto = true;
        }
      }
      if (!drewPhoto) {
        x.fillStyle = "#b6c7d6";
        x.beginPath(); x.arc(px + pw / 2, py + 128, 58, 0, Math.PI * 2); x.fill();
        x.beginPath(); x.ellipse(px + pw / 2, py + 300, 92, 78, 0, Math.PI, Math.PI * 2); x.fill();
      }
      const rows = [["Employee Name", d.name], ["Job Category", d.category], ["Father / Husband Name", d.guardian], ["CNIC", d.cnic], ["Employee ID", d.id]];
      let fy = 178;
      rows.forEach(([labelText, value], i) => {
        x.fillStyle = "#123a5c"; x.font = "900 23px Arial, sans-serif";
        x.fillText(labelText, 340, fy);
        x.fillStyle = ink; fit(String(value), 620, 38, "900");
        x.fillText(String(value), 340, fy + 42);
        if (i < rows.length - 1) { x.strokeStyle = "#dbe6ee"; x.lineWidth = 2; x.beginPath(); x.moveTo(340, fy + 58); x.lineTo(965, fy + 58); x.stroke(); }
        fy += 76;
      });
      drawBadge(172, 566, false);
      x.fillStyle = navy; x.fillRect(0, H - 14, W, 14);
    } else {
      if (logo) x.drawImage(logo, W / 2 - 72, 28, 144, 144);
      x.fillStyle = navy; x.textAlign = "center";
      fit("EASY HIRING PAKISTAN", 900, 54, "900");
      x.fillText("EASY HIRING PAKISTAN", W / 2, 228);
      x.textAlign = "left";
      drawBadge(W / 2, 282, true);
      const lines = [
        ["Employee ID: ", d.id],
        ["Office Address: ", "Office No 5, Sardar Arcade, G 11 Markaz, Islamabad"],
        ["WhatsApp: ", "0335 855 3964"],
        ["HR Email: ", "hr@easyhiringpakistan.com"]
      ];
      let ly = 372;
      lines.forEach(([a, b]) => {
        x.fillStyle = navy; x.font = "900 30px Arial, sans-serif";
        x.fillText(a, 70, ly);
        const aw = x.measureText(a).width;
        x.fillStyle = "#12334d"; fit(b, 900 - aw, 30, "400");
        x.fillText(b, 70 + aw, ly);
        ly += 48;
      });
      x.fillStyle = "#587086"; x.font = "400 25px Arial, sans-serif";
      x.fillText("If found, please return to Easy Hiring Pakistan.", 70, ly + 6);
      if (signature) {
        const sw = 235, sh = sw * signature.height / signature.width;
        x.drawImage(signature, 825 - sw / 2, 566 - sh, sw, sh);
      }
      x.strokeStyle = "#334e63"; x.lineWidth = 2;
      x.beginPath(); x.moveTo(700, 566); x.lineTo(950, 566); x.stroke();
      x.fillStyle = "#334e63"; x.font = "400 23px Arial, sans-serif"; x.textAlign = "center";
      x.fillText("Authorized Signature", 825, 598);
      x.textAlign = "left";
      x.fillStyle = cyan; x.fillRect(0, H - 12, W, 12);
    }
    return canvas;
  }
  async function downloadPvc(row, index, side, article) {
    await loadPvcPhoto(row, index, article);
    const canvas = await drawPvcCard(row, index, side);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = String(titleFor(row, "staff")).replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 50);
    a.href = url;
    a.download = "employee-pvc-card-" + side + "-" + (slug || "staff") + ".jpg";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    statusEl.textContent = "Employee PVC card " + side + " JPG downloaded at print size.";
  }
  async function printPvc(row, index, article) {
    const win = window.open("", "_blank");
    if (!win) throw new Error("Please allow pop ups to print the PVC card.");
    win.document.write("<p style='font-family:Arial,sans-serif;padding:24px'>Preparing PVC card for print.</p>");
    await loadPvcPhoto(row, index, article);
    const front = await drawPvcCard(row, index, "front");
    const back = await drawPvcCard(row, index, "back");
    win.document.write("<!doctype html><html><head><title>Employee PVC card</title><style>@page{size:85.6mm 54mm;margin:0}html,body{margin:0;padding:0}img{display:block;width:85.6mm;height:54mm;page-break-after:always}img:last-child{page-break-after:auto}</style></head><body><img src='" + front.toDataURL("image/jpeg", 0.95) + "'><img src='" + back.toDataURL("image/jpeg", 0.95) + "'></body></html>");
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 350);
    statusEl.textContent = "Print window opened at PVC card size, front page then back page.";
  }
  function card(row, kind, index) {
    const status = row.status || (kind === "client" ? "open" : "pending");
    const options = [...new Set([status, ...(STATUSES[kind] || STATUSES.staff)])].map((s) => '<option value="' + esc(s) + '"' + (s === status ? " selected" : "") + ">" + esc(statusLabel(s)) + "</option>").join("");
    const when = row.created_at ? new Date(row.created_at).toLocaleString() : "";
    const adminBadgeClass = kind === "staff" && status === "approved" ? (row.verified_badge ? " verified" : " approved-unverified") : "";
    const docs = docPaths(row);
    const editLine = String(row.description || row.experience || "").split("\n").find((line) => line.startsWith("Edited, office review needed:"));
    // The red alert must clear by itself once the office saves a
    // status such as Approved. Saving clears needs_review, but the
    // packed edit marker line stays in the record text, so the
    // marker alone must never revive the alert. It only counts as
    // a fallback for older records where needs_review is missing,
    // and only while the record is still Pending, because an edit
    // always returns the record to Pending and any later status
    // means the office has already acted on it.
    const needsReview = status === "pending" && (row.needs_review === true || (row.needs_review == null && Boolean(editLine)));
    const editedWhen = row.edited_at ? new Date(row.edited_at).toLocaleString() : editLine ? editLine.slice("Edited, office review needed:".length).trim() : "";
    const editAlert = needsReview ? '<p class="admin-edit-alert">Edited profile, office review needed' + (editedWhen ? " on " + esc(editedWhen) : "") + (kind === "staff" ? ". The badge is removed and this profile is hidden from the main display until you approve it again." : ". This job is hidden from New Jobs until you set it Open again.") + "</p>" : "";
    const packedValue = (t) => { const l = String(row.experience || "").split("\n").find((x) => x.startsWith(t + ":")); return l ? l.slice(t.length + 1).trim() : ""; };
    const cleanExperience = String(row.experience || "").split("\nQualifications:")[0].trim();
    const editInput = (name, labelText, value, type) => '<label>' + esc(labelText) + '<input data-profile-field="' + name + '" type="' + (type || "text") + '" value="' + esc(value || "") + '"></label>';
    const editSelect = (name, labelText, value, options) => {
      const opts = [...options];
      if (value && !opts.includes(value)) opts.push(value);
      return '<label>' + esc(labelText) + '<select data-profile-field="' + name + '">' + opts.map((o) => '<option value="' + esc(o) + '"' + (o === value ? " selected" : "") + '>' + esc(o) + '</option>').join("") + '</select></label>';
    };
    const profileEdit = kind === "staff" ? '<div class="admin-profile-edit" data-profile-edit-box hidden><h4>Edit this staff profile</h4><p>Admin can correct the complete staff record here. Documents, status and badge stay unchanged. Private contact details stay admin only.</p><div class="admin-profile-edit-grid">' +
      editInput("full_name", "Full name", titleFor(row, kind)) +
      editSelect("role_applied", "Job category", row.role_applied || "", ["Nursing Staff", "Patient Attendants", "Elder Care", "House Maids", "Babysitter and Nannies", "Chef and Cook", "Batman and Helper", "Driver", "Security Guards", "Office Staff", "Couple Job", "Online Quran Teachers", "Beauticians"]) +
      editInput("office_job_name", "Office job name", row.office_job_name || packedValue("Office job name")) +
      editSelect("duty_preference", "Duty preference", row.duty_preference || packedValue("Duty preference"), ["Live in (24 hours)", "12 hours duty", "Both live in and 12 hours suit me"]) +
      editInput("expected_salary", "Expected salary", row.expected_salary || "", "number") +
      editInput("qualifications", "Qualifications", row.qualifications || packedValue("Qualifications")) +
      '<label class="full">Experience<textarea data-profile-field="experience" rows="4">' + esc(cleanExperience) + '</textarea></label>' +
      editInput("area", "Area", row.area || packedValue("Area")) +
      editInput("home_city", "From home district", row.home_city || packedValue("From home city")) +
      editInput("job_city", "Want job in district", row.job_city || packedValue("Want job in city") || row.city || "") +
      editInput("age", "Age", row.age || packedValue("Age"), "number") +
      editInput("date_of_birth", "Date of birth", row.date_of_birth ? String(row.date_of_birth).slice(0, 10) : "", "date") +
      editInput("phone", "Mobile or WhatsApp", row.phone || packedValue("Mobile"), "tel") +
      editInput("email", "Email", row.email || packedValue("Email"), "email") +
      editInput("cnic", "CNIC number", row.cnic || "") +
      editInput("guardian_name", "Father or spouse name", row.guardian_name || packedValue("Father or spouse name")) +
      editInput("guarantor_name", "Guarantor name", row.guarantor_name || packedValue("Guarantor name")) +
      editInput("guarantor_relation", "Guarantor relation", row.guarantor_relation || packedValue("Guarantor relation")) +
      editInput("guarantor_phone", "Guarantor phone", row.guarantor_phone || packedValue("Guarantor phone"), "tel") +
      editInput("reference_name", "Reference introduced by", row.reference_name || packedValue("Reference introduced by")) +
      editInput("reference_phone", "Reference phone", row.reference_phone || packedValue("Reference phone"), "tel") +
      '</div><p style="margin:14px 0 0"><button type="button" data-profile-save="' + index + '">Save profile details</button></p></div>' : "";
    const docButtons = docs.map((d, i) => '<button type="button" class="admin-doc" data-doc="' + index + ":" + i + '">Open ' + esc(d.name) + "</button>").join("");
    return '<article class="admin-card"><div class="admin-card-head"><div><h3>' + esc(titleFor(row, kind)) + '</h3><p class="admin-meta">' + esc([row.role_needed || row.role_applied, kind === "staff" ? ((row.home_city ? "From " + row.home_city : "") + (row.job_city || row.city ? " Want job in " + (row.job_city || row.city) : "")) : row.city, when].filter(Boolean).join(" | ")) + '</p></div><span class="admin-badge' + adminBadgeClass + '">' + esc(needsReview ? "Edited, review needed" : statusLabel(status)) + '</span></div>' + editAlert +
      '<div class="admin-fields">' + fieldsFor(row, kind).map(([k, v]) => '<div class="admin-field"><strong>' + esc(k) + "</strong><span>" + esc(v) + "</span></div>").join("") + "</div>" +
      '<div class="admin-actions"><label>Status <select data-status="' + kind + ":" + index + '">' + options + '</select></label>' +
      (kind === "staff" ? '<label class="admin-verified"><input type="checkbox" data-verified="staff:' + index + '"' + (row.verified_badge ? " checked" : "") + '> Green Verified badge on main display</label>' : "") +
      '<button type="button" data-save="' + kind + ":" + index + '">' + (kind === "staff" ? "Save status and badge" : "Save status") + "</button>" +
        '<button type="button" data-pdf="' + kind + ":" + index + '">Download full PDF record</button>' +
        (kind === "staff" ? '<button type="button" class="admin-doc" data-profile-toggle="' + index + '">Edit staff profile</button>' : "") +
        (kind === "staff" ? '<button type="button" class="admin-doc" data-pvc-toggle="' + index + '">Employee PVC card</button>' : "") + docButtons + '<button type="button" class="admin-delete" data-delete="' + kind + ":" + index + '">' + (kind === "staff" ? "Delete this profile" : "Delete this record") + "</button>" +
      (kind === "staff"
        ? '<p class="admin-save-help"><strong>How to use Save status and badge.</strong> Choose the status first. Tick the green Verified badge box only when verification is complete. Then press Save status and badge. Approved profiles show on the main display. Hired profiles show on the Staff Status page. Rejected and blacklisted profiles stay hidden and are counted without names. With the box ticked the public badge is green. Without the tick the public badge is yellow and says Approved profile. Nothing changes until you press save.</p>'
        : '<p class="admin-save-help"><strong>How to use Save status.</strong> Choose the status first, then press Save status. Open and other active statuses show this job on the New Jobs display with client name and contact details hidden. Hired or Closed hides the job from the display. Nothing changes until you press save.</p>') +
      profileEdit +
      (kind === "staff" ? pvcPreview(row, index) : "") +
      "</div></article>";
  }

  function signupRows() {
    return Object.values(profiles)
      .filter((row) => row && row.role !== "admin")
      .sort((a, b) => String(b.created_at || b.updated_at || "").localeCompare(String(a.created_at || a.updated_at || "")));
  }
  function signupFormState(row) {
    const email = String(row.email || "").trim().toLowerCase();
    const clientForm = clients.some((r) => r.client_id === row.id || (email && String(r.email || "").trim().toLowerCase() === email));
    const staffForm = staff.some((r) => r.applicant_id === row.id || (email && String(r.email || "").trim().toLowerCase() === email));
    if (clientForm && staffForm) return "Form submitted, client and staff";
    if (clientForm) return "Form submitted, client requirement";
    if (staffForm) return "Form submitted, staff application";
    return "No form yet";
  }
  function signupCard(row) {
    const name = row.full_name || [row.first_name, row.second_name].filter(Boolean).join(" ") || "Name not given";
    const role = row.role === "client" ? "Client, wants staff" : row.role === "staff" ? "Staff, wants job" : "Role not chosen yet";
    const when = row.created_at ? new Date(row.created_at).toLocaleString() : "";
    const formState = signupFormState(row);
    const fields = [
      ["Role", role],
      ["Email", row.email],
      ["Phone", row.phone || "Phone missing"],
      ["District", row.city],
      ["Area", row.area],
      ["Signed up", when],
      ["Form status", formState]
    ].filter(([, v]) => v);
    return '<article class="admin-card"><div class="admin-card-head"><div><h3>' + esc(name) + '</h3><p class="admin-meta">' + esc([role, row.city, when].filter(Boolean).join(" | ")) + '</p></div><span class="admin-badge ' + (formState === "No form yet" ? "no-form" : "form-submitted") + '">' + esc(formState) + '</span></div>' +
      '<div class="admin-fields">' + fields.map(([k, v]) => '<div class="admin-field' + (k === "Phone" && v === "Phone missing" ? " phone-missing" : "") + '"><strong>' + esc(k) + "</strong><span>" + esc(v) + "</span></div>").join("") + "</div></article>";
  }
  let adminFolder = "all";
  document.querySelectorAll("[data-admin-folder]").forEach((btn) => btn.addEventListener("click", () => {
    adminFolder = adminFolder === btn.dataset.adminFolder ? "all" : btn.dataset.adminFolder;
    render();
    const target = document.getElementById(adminFolder === "pending" ? "admin-pending-section" : adminFolder === "staff" ? "admin-staff-section" : adminFolder === "signups" ? "admin-signups-section" : "admin-clients-section");
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  function render(preserveControls = true) {
    const savedControls = new Map();
    if (preserveControls) {
      ["admin-clients", "admin-staff", "admin-pending"].forEach((sectionId) => {
        const section = document.getElementById(sectionId);
        if (!section) return;
        section.querySelectorAll(".admin-card").forEach((article) => {
          const saveBtn = article.querySelector("[data-save]");
          if (!saveBtn) return;
          const profileFields = {};
          article.querySelectorAll("[data-profile-field]").forEach((el) => { profileFields[el.dataset.profileField] = el.value; });
          savedControls.set(sectionId + "|" + saveBtn.dataset.save, {
            status: article.querySelector("[data-status]")?.value,
            verified: article.querySelector("[data-verified]")?.checked,
            profileFields,
            editHidden: article.querySelector("[data-profile-edit-box]")?.hidden,
            pvcHidden: article.querySelector("[data-pvc-box]")?.hidden
          });
        });
      });
    }
    const q = (searchEl.value || "").trim().toLowerCase();
    const editedFirst = (a, b) => (b[0].needs_review ? 1 : 0) - (a[0].needs_review ? 1 : 0);
    const c = clients.map((r, i) => [r, i]).filter(([r]) => matches(r, "client", q)).sort(editedFirst);
    const s = staff.map((r, i) => [r, i]).filter(([r]) => matches(r, "staff", q)).sort(editedFirst);
    document.getElementById("admin-clients").innerHTML = c.length ? c.map(([r, i]) => card(r, "client", i)).join("") : '<div class="admin-empty">No client requirements found.</div>';
    document.getElementById("admin-staff").innerHTML = s.length ? s.map(([r, i]) => card(r, "staff", i)).join("") : '<div class="admin-empty">No staff applications found.</div>';
    document.getElementById("admin-client-count").textContent = q ? c.length : clients.length;
    document.getElementById("admin-staff-count").textContent = q ? s.length : staff.length;
    const isPending = (r) => r.needs_review || ["new", "pending", "open", ""].includes(r.status || "");
    document.getElementById("admin-new-count").textContent = [...clients, ...staff].filter(isPending).length;
    const pending = [...c.filter(([r]) => isPending(r)).map(([r, i]) => [r, "client", i]), ...s.filter(([r]) => isPending(r)).map(([r, i]) => [r, "staff", i])];
    document.getElementById("admin-pending").innerHTML = pending.length ? pending.map(([r, kind, i]) => card(r, kind, i)).join("") : '<div class="admin-empty">No new or pending records found.</div>';

    const signups = signupRows();
    const signupMatches = signups.filter((row) => !q || JSON.stringify(row).toLowerCase().includes(q) || signupFormState(row).toLowerCase().includes(q) || (!row.phone && "phone missing".includes(q)));
    const signupsEl = document.getElementById("admin-signups");
    if (signupsEl) signupsEl.innerHTML = profilesError ? '<div class="admin-empty">Signup accounts could not load. Please refresh records.</div>' : signupMatches.length ? signupMatches.map(signupCard).join("") : '<div class="admin-empty">No signups found.</div>';
    const signupsCount = document.getElementById("admin-signups-count");
    if (signupsCount) signupsCount.textContent = q ? signupMatches.length : signups.length;
    document.getElementById("admin-clients-section").hidden = !(adminFolder === "all" || adminFolder === "client");
    document.getElementById("admin-staff-section").hidden = !(adminFolder === "all" || adminFolder === "staff");
    document.getElementById("admin-pending-section").hidden = adminFolder !== "pending";
    const signupsSection = document.getElementById("admin-signups-section");
    if (signupsSection) signupsSection.hidden = adminFolder !== "signups";
    document.querySelectorAll("[data-admin-folder]").forEach((btn) => { const on = btn.dataset.adminFolder === adminFolder; btn.classList.toggle("active", on); btn.setAttribute("aria-pressed", on ? "true" : "false"); const small = btn.querySelector("small"); if (small) small.textContent = on ? "Showing only this list, tap again for all" : "Tap to open"; });
    savedControls.forEach((saved, key) => {
      const splitAt = key.indexOf("|");
      const section = document.getElementById(key.slice(0, splitAt));
      const saveKey = key.slice(splitAt + 1);
      const saveBtn = section && section.querySelector('[data-save="' + saveKey + '"]');
      const article = saveBtn && saveBtn.closest(".admin-card");
      if (!article) return;
      const statusSelect = article.querySelector("[data-status]");
      if (statusSelect && saved.status && [...statusSelect.options].some((o) => o.value === saved.status)) statusSelect.value = saved.status;
      const verifiedBox = article.querySelector("[data-verified]");
      if (verifiedBox && typeof saved.verified === "boolean") verifiedBox.checked = saved.verified;
      Object.entries(saved.profileFields || {}).forEach(([name, value]) => {
        const el = article.querySelector('[data-profile-field="' + name + '"]');
        if (el) el.value = value;
      });
      const editBox = article.querySelector("[data-profile-edit-box]");
      if (editBox && typeof saved.editHidden === "boolean") {
        editBox.hidden = saved.editHidden;
        const toggle = article.querySelector("[data-profile-toggle]");
        if (toggle) toggle.textContent = editBox.hidden ? "Edit staff profile" : "Hide profile edit";
      }
      const pvcBox = article.querySelector("[data-pvc-box]");
      if (pvcBox && typeof saved.pvcHidden === "boolean") {
        pvcBox.hidden = saved.pvcHidden;
        const toggle = article.querySelector("[data-pvc-toggle]");
        if (toggle) toggle.textContent = pvcBox.hidden ? "Employee PVC card" : "Hide PVC card";
      }
    });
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
    profilesError = p.error || null;
    (p.data || []).forEach((row) => { profiles[row.id] = row; });
    const lifetimeEl = document.getElementById("admin-signedin-lifetime-count");
    if (lifetimeEl && (!p.error)) lifetimeEl.textContent = Object.keys(profiles).length.toLocaleString();
    if (!p.error) {
      const roleCount = (role) => Object.values(profiles).filter((row) => row.role === role).length.toLocaleString();
      const clientEl = document.getElementById("admin-client-lifetime-count");
      const staffEl = document.getElementById("admin-staff-lifetime-count");
      if (clientEl) clientEl.textContent = roleCount("client");
      if (staffEl) staffEl.textContent = roleCount("staff");
    }
    if (p.error) statusEl.textContent = "Records loaded. Account details could not load. " + p.error.message;
    adminDashboard.hidden = false;
    if (!p.error) statusEl.textContent = "Signed in as admin. Records loaded.";
    render(false);
  }
  let presenceTimer = null;
  async function loadPresence() {
    const note = document.getElementById("admin-presence-note");
    const setCount = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = Number(value || 0).toLocaleString();
    };
    try {
      const { data, error } = await supabase.rpc("admin_presence_counts");
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) throw new Error("No count returned");
      setCount("admin-online-count", row.online_now);
      setCount("admin-signedin-count", row.signed_in_now);
      setCount("admin-visitor-count", row.visitors_now);
      setCount("admin-active-today-count", row.active_today);
      setCount("admin-signedin-today-count", row.signed_in_today);
      if (row.signed_in_lifetime != null) setCount("admin-signedin-lifetime-count", row.signed_in_lifetime);
      if (row.client_signed_in_lifetime != null) setCount("admin-client-lifetime-count", row.client_signed_in_lifetime);
      if (row.staff_signed_in_lifetime != null) setCount("admin-staff-lifetime-count", row.staff_signed_in_lifetime);
      if (row.visitors_lifetime != null) setCount("admin-visitors-lifetime-count", row.visitors_lifetime);
      if (note) note.textContent = "Updated " + new Date().toLocaleTimeString() + ". Online means seen in the last two minutes. This admin page is not counted, and no visitor name or contact detail is shown.";
    } catch (error) {
      if (note) note.textContent = "Online count setup is being finished. Records below still work as normal, and no visitor name or contact detail is shown.";
    }
  }
  function pdfEscape(text) {
    // The built in PDF font is Latin only. Urdu script is named as
    // such instead of silently vanishing from the record.
    return String(text)
      .replace(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+/g, "[Urdu text, see dashboard]")
      .replace(/[^\x20-\x7E]/g, " ")
      .replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  }
  async function fetchDocImage(doc) {
    // Returns {image:{bytes,width,height}} for a readable image, or
    // {reason:"pdf"|"missing"|"unreadable"} so the PDF can say
    // plainly why a document page has no picture. A missing file
    // must never be reported as safely stored.
    let signedUrl = "";
    try {
      const { data, error } = await supabase.storage.from("documents").createSignedUrl(doc.path, 3600);
      if (error || !data || !data.signedUrl) return { reason: "missing" };
      signedUrl = data.signedUrl;
    } catch (e) { return { reason: "missing" }; }
    let blob = null;
    try {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
      try {
        const response = await fetch(signedUrl, controller ? { signal: controller.signal } : undefined);
        if (!response.ok) return { reason: "missing" };
        blob = await response.blob();
      } finally { if (timer) clearTimeout(timer); }
    } catch (e) { return { reason: "unreadable" }; }
    if (/pdf/i.test(blob.type) || /\.pdf($|\?)/i.test(doc.path)) return { reason: "pdf" };
    try {
      let source = null, srcW = 0, srcH = 0, objectUrl = "";
      try {
        // Ask the browser to shrink while decoding and honour the
        // photo orientation, so a large phone photo does not use
        // full size memory on mobile or print sideways.
        try { source = await createImageBitmap(blob, { imageOrientation: "from-image", resizeWidth: 1600 }); }
        catch (e) { source = await createImageBitmap(blob); }
        srcW = source.width; srcH = source.height;
      } catch (e) {
        // Some mobile browsers decode formats through an image
        // element that createImageBitmap rejects.
        objectUrl = URL.createObjectURL(blob);
        source = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = objectUrl;
        });
        srcW = source.naturalWidth; srcH = source.naturalHeight;
      }
      if (!srcW || !srcH) throw new Error("empty image");
      const scale = Math.min(1, 1600 / Math.max(srcW, srcH));
      const width = Math.max(1, Math.round(srcW * scale));
      const height = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(source, 0, 0, width, height);
      if (source.close) source.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      if (!jpeg) return { reason: "unreadable" };
      return { image: { bytes: new Uint8Array(await jpeg.arrayBuffer()), width, height } };
    } catch (e) { return { reason: "unreadable" }; }
  }
  async function fetchLogoImage(file, size) {
    try {
      const response = await fetch(new URL("../images/" + (file || "logo.png"), window.location.href));
      if (!response.ok) return null;
      const blob = await response.blob();
      let source = null;
      try { source = await createImageBitmap(blob, { resizeWidth: size || 320, resizeHeight: size || 320 }); }
      catch (e) { source = await createImageBitmap(blob); }
      const width = size || 320, height = size || 320;
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(source, 0, 0, width, height);
      if (source.close) source.close();
      const pixels = ctx.getImageData(0, 0, width, height).data;
      const rgb = new Uint8Array(width * height * 3);
      const alpha = new Uint8Array(width * height);
      for (let i = 0, p = 0; i < pixels.length; i += 4, p++) {
        rgb[p * 3] = pixels[i]; rgb[p * 3 + 1] = pixels[i + 1]; rgb[p * 3 + 2] = pixels[i + 2];
        alpha[p] = pixels[i + 3];
      }
      const compress = async (bytes) => {
        if (typeof CompressionStream === "undefined") return { bytes, filter: "" };
        try {
          const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
          return { bytes: new Uint8Array(await new Response(stream).arrayBuffer()), filter: " /Filter /FlateDecode" };
        } catch (e) { return { bytes, filter: "" }; }
      };
      return { width, height, rgb: await compress(rgb), alpha: await compress(alpha) };
    } catch (e) { return null; }
  }
  async function downloadPdf(row, kind) {
    const docs = docPaths(row);
    statusEl.hidden = false;
    statusEl.textContent = "Preparing PDF with complete details" + (docs.length ? " and document pages" : "") + ". Please wait.";
    const docResults = [];
    for (const doc of docs) docResults.push(await fetchDocImage(doc));
    const logo = await fetchLogoImage();
    const badgeWanted = kind === "staff" && ["approved", "placed"].includes(row.status);
    const badge = badgeWanted ? await fetchLogoImage(row.verified_badge ? "approved-verified-badge.png" : "approved-profile-badge.png?v=20261225c", 400) : null;
    const docNote = (result) => result.image
      ? "Included on its own page in this PDF"
      : result.reason === "pdf" ? "Stored as a PDF file, open it from the admin dashboard"
      : result.reason === "missing" ? "File could not be found in private storage, please ask the applicant to upload it again"
      : "Could not be read as an image, open it from the admin dashboard";

    const W = 595, H = 842, M = 46;
    const wrapText = (text, maxChars) => {
      const out = [];
      String(text == null ? "" : text).split(/\n+/).forEach((part) => {
        const words = part.split(/\s+/).filter(Boolean);
        if (!words.length) { out.push(""); return; }
        let cur = "";
        words.forEach((w) => {
          if (cur && (cur + " " + w).length > maxChars) { out.push(cur); cur = w; }
          else cur = cur ? cur + " " + w : w;
          while (cur.length > maxChars) { out.push(cur.slice(0, maxChars)); cur = cur.slice(maxChars); }
        });
        if (cur) out.push(cur);
      });
      return out.length ? out : [""];
    };
    const profile = profileFor(row, kind);
    const packedVal = (labelText) => {
      const line = String(row.experience || "").split("\n").find((l) => l.startsWith(labelText + ":"));
      return line ? line.slice(labelText.length + 1).trim() : "";
    };
    const sections = [];
    if (kind === "staff") {
      sections.push(["Personal details", [
        ["Full name", row.full_name], ["Father or spouse name", row.guardian_name || packedVal("Father or spouse name")],
        ["Date of birth", row.date_of_birth ? String(row.date_of_birth).slice(0, 10) : ""], ["Age", row.age || packedVal("Age")],
        ["CNIC number", row.cnic], ["From home city", row.home_city || packedVal("From home city")], ["Want job in city", row.job_city || packedVal("Want job in city") || row.city], ["Area", row.area || packedVal("Area")]
      ]]);
      sections.push(["Contact and location", [
        ["Mobile or WhatsApp", row.phone || packedVal("Mobile")], ["Email", row.email || profile.email],
        ["Current location", (row.location_latitude && row.location_longitude)
          ? row.location_latitude + ", " + row.location_longitude + " (accuracy about " + (row.location_accuracy || "?") + " metres)"
          : "Not shared"],
        ["Location map", (row.location_latitude && row.location_longitude)
          ? "https://www.google.com/maps?q=" + row.location_latitude + "," + row.location_longitude : ""],
        ["Location captured at", row.location_captured_at || packedVal("Location captured at")]
      ]]);
      sections.push(["Work details", [
        ["Job category", row.role_applied], ["Office job name", row.office_job_name || packedVal("Office job name")],
        ["Duty preference", row.duty_preference || packedVal("Duty preference")],
        ["Qualifications", row.qualifications || packedVal("Qualifications")],
        ["Experience", String(row.experience || "").split("\nQualifications:")[0]],
        ["Expected salary", row.expected_salary]
      ]]);
      sections.push(["Guarantor reference", [
        ["Guarantor name", row.guarantor_name || packedVal("Guarantor name")],
        ["Relation", row.guarantor_relation || packedVal("Guarantor relation")],
        ["Guarantor phone", row.guarantor_phone || packedVal("Guarantor phone")]
      ]]);
      sections.push(["Reference", [
        ["Introduced by", row.reference_name || packedVal("Reference introduced by")],
        ["Reference phone", row.reference_phone || packedVal("Reference phone")]
      ]]);
    } else {
      sections.push(["Requirement details", fieldsFor(row, kind)]);
    }
    sections.push(["Documents checklist", docs.length
      ? docs.map((d, i) => [d.name, docNote(docResults[i])])
      : [["Documents", "No documents uploaded"]]]);

    // Build page content streams. Text pages first, then one page
    // per document image so CNIC, photo, electricity bill and
    // certificate each get a full clear page.
    const pages = [];
    let ops = [];
    let y = 0;
    const text = (x, yy, size, str, bold, color) => {
      ops.push("BT /" + (bold ? "F2" : "F1") + " " + size + " Tf " + (color || "0.12 0.16 0.22") + " rg " +
        x.toFixed(1) + " " + yy.toFixed(1) + " Td (" + pdfEscape(str) + ") Tj ET");
    };
    const rect = (x, yy, w, h, color) => {
      ops.push(color + " rg " + x.toFixed(1) + " " + yy.toFixed(1) + " " + w.toFixed(1) + " " + h.toFixed(1) + " re f");
    };
    const logoOp = (x, yy, size) => { if (logo) ops.push("q " + size + " 0 0 " + size + " " + x + " " + yy + " cm /Logo Do Q"); };
    const newPage = () => {
      pages.push({ ops, image: null }); ops = [];
      rect(0, H - 58, W, 58, "0.03 0.18 0.30");
      logoOp(M, H - 52, 44);
      text(M + 54, H - 36, 15, "Easy Hiring Pakistan", true, "1 1 1");
      y = H - 88;
    };
    const ensure = (need) => { if (y - need < 64) newPage(); };

    rect(0, H - 96, W, 96, "0.03 0.18 0.30");
    logoOp(M, H - 84, 68);
    text(M + 80, H - 46, 20, "Easy Hiring Pakistan", true, "1 1 1");
    text(M + 80, H - 68, 12, kind === "client" ? "Client Requirement Record" : "Staff Application Record", false, "0.75 0.88 1");
    text(W - 210, H - 46, 11, "Status: " + statusLabel(row.status || (kind === "client" ? "open" : "pending")), true, "1 1 1");
    text(W - 210, H - 68, 10, kind === "staff"
      ? (row.status === "approved" ? (row.verified_badge ? "Green Verified Staff" : "Yellow Approved profile") : row.status === "placed" ? "Shown on Staff Status page" : "Not on main display")
      : (["placed", "closed"].includes(row.status) ? "Hidden from New Jobs" : "Shown on New Jobs"), false, "0.75 0.88 1");
    y = H - 132;
    wrapText(titleFor(row, kind), 42).forEach((line) => { ensure(28); text(M, y, 19, line, true, "0.03 0.18 0.30"); y -= 24; });
    wrapText([row.role_needed || row.role_applied, kind === "staff" ? ((row.home_city || packedVal("From home city") ? "From " + (row.home_city || packedVal("From home city")) : "") + (row.job_city || packedVal("Want job in city") || row.city ? " Want job in " + (row.job_city || packedVal("Want job in city") || row.city) : "")) : row.city, row.created_at ? "Submitted " + new Date(row.created_at).toLocaleString() : ""].filter(Boolean).join("  |  "), 84)
      .forEach((line) => { ensure(18); text(M, y, 11, line, false, "0.35 0.45 0.55"); y -= 15; });
    y -= 15;

    sections.forEach(([title, rows]) => {
      const visible = rows.filter(([, v]) => v != null && String(v).trim() !== "");
      if (!visible.length) return;
      ensure(52);
      rect(M, y - 6, W - M * 2, 26, "0.88 0.94 1");
      text(M + 12, y + 2, 13, title, true, "0.03 0.18 0.30");
      y -= 34;
      visible.forEach(([k, v]) => {
        // A long value continues on the next page. Drawing it all
        // on one page pushed the end of long experience text off
        // the bottom of the sheet where nobody could read it.
        const lines = wrapText(v, 58);
        let index = 0, firstChunk = true;
        while (index < lines.length) {
          if (y < 84) newPage();
          const fit = Math.max(1, Math.min(lines.length - index, Math.floor((y - 70) / 15) + 1));
          text(M + 4, y, 11, firstChunk ? k : k + " (continued)", true, "0.25 0.35 0.45");
          for (let i = 0; i < fit; i++) text(M + 168, y - i * 15, 11, lines[index + i], false);
          index += fit;
          firstChunk = false;
          y -= Math.max(20, fit * 15 + 6);
          if (index >= lines.length) rect(M, y + 12, W - M * 2, 0.6, "0.88 0.92 0.96");
        }
      });
      y -= 14;
    });
    const privacyLines = wrapText("Private office record. Contact details, CNIC, guarantor details, location and documents must stay with the office and be shared only with explicit consent through the office.", 92);
    ensure(privacyLines.length * 14 + 10);
    privacyLines.forEach((line) => { text(M, y, 10, line, false, "0.45 0.25 0.05"); y -= 14; });
    pages.push({ ops, image: null });

    docs.forEach((doc, i) => {
      const result = docResults[i];
      const img = result.image || null;
      const docOps = [];
      const keepOps = ops; ops = docOps;
      rect(0, H - 72, W, 72, "0.03 0.18 0.30");
      logoOp(M, H - 64, 56);
      text(M + 66, H - 40, 17, doc.name, true, "1 1 1");
      const subtitle = titleFor(row, kind) + "  |  private office document";
      text(M + 66, H - 60, 11, subtitle.length > 68 ? subtitle.slice(0, 65) + "..." : subtitle, false, "0.75 0.88 1");
      if (!img) {
        const message = result.reason === "pdf"
          ? "This document was uploaded as a PDF file, so it is not printed inside this summary. Open it from the admin dashboard with the Open " + doc.name + " button. File name: " + doc.path.split("/").pop()
          : result.reason === "missing"
            ? "This document file could not be found in private storage, so it is not included here. Please ask the applicant to upload it again. File name: " + doc.path.split("/").pop()
            : "This document could not be read as an image, so it is not printed inside this summary. Open it from the admin dashboard with the Open " + doc.name + " button. File name: " + doc.path.split("/").pop();
        wrapText(message, 88).forEach((line, n) => text(M, H - 120 - n * 16, 12, line, false));
      }
      pages.push({ ops: docOps, image: img });
      ops = keepOps;
    });

    // Professional round approval stamp on every page of an approved
    // or hired staff record. Green with Verified Badge only when the
    // office ticked verification, amber Approved Profile otherwise,
    // so the stamp never claims a badge that was not given.
    const stampWanted = kind === "staff" && ["approved", "placed"].includes(row.status);
    const stampColor = row.verified_badge ? "0.08 0.50 0.24" : "0.71 0.33 0.04";
    const stampBottom = row.verified_badge ? "VERIFIED BADGE" : "APPROVED PROFILE";
    function approvalStampOps() {
      if (!stampWanted) return "";
      if (badge) {
        const a = -8 * Math.PI / 180, c = Math.cos(a).toFixed(4), sn = Math.sin(a).toFixed(4);
        return "q /GSSTAMP gs " + c + " " + sn + " " + (-sn) + " " + c + " " + (W - M - 58) + " 118 cm q 116 0 0 116 -58 -58 cm /Badge Do Q Q";
      }
      const R = 54, r = 43, k = 0.5523;
      const circle = (rad) => {
        const c = rad * k;
        return [rad + " 0 m", rad + " " + c + " " + c + " " + rad + " 0 " + rad + " c",
          (-c) + " " + rad + " " + (-rad) + " " + c + " " + (-rad) + " 0 c",
          (-rad) + " " + (-c) + " " + (-c) + " " + (-rad) + " 0 " + (-rad) + " c",
          c + " " + (-rad) + " " + rad + " " + (-c) + " " + rad + " 0 c"].join(" ");
      };
      const arcText = (word, radius, centerAngle, flip) => {
        const chars = word.split("");
        const step = (flip ? 6.4 : 7.2) / radius;
        return chars.map((ch, i) => {
          const a = centerAngle + (i - (chars.length - 1) / 2) * step * (flip ? 1 : -1);
          const x = Math.cos(a) * radius, y = Math.sin(a) * radius;
          const rot = a + (flip ? Math.PI / 2 : -Math.PI / 2);
          const cos = Math.cos(rot).toFixed(4), sin = Math.sin(rot).toFixed(4);
          return "BT /F2 8.5 Tf " + stampColor + " rg " + cos + " " + sin + " " + (-sin) + " " + cos + " " +
            x.toFixed(1) + " " + y.toFixed(1) + " Tm (" + pdfEscape(ch) + ") Tj ET";
        }).join("\n");
      };
      const angle = -8 * Math.PI / 180;
      const cos = Math.cos(angle).toFixed(4), sin = Math.sin(angle).toFixed(4);
      const cx = W - M - 58, cy = 118;
      return ["q /GSSTAMP gs " + cos + " " + sin + " " + (-sin) + " " + cos + " " + cx + " " + cy + " cm",
        "1 1 1 rg " + circle(R) + " f",
        stampColor + " RG 2.6 w " + circle(R) + " S",
        stampColor + " RG 1.1 w " + circle(r) + " S",
        arcText("APPROVED", 45.5, Math.PI / 2, false),
        arcText(stampBottom, 50, -Math.PI / 2, true),
        logo ? "q 46 0 0 46 -23 -23 cm /Logo Do Q" : "BT /F2 9 Tf " + stampColor + " rg -28 -3 Td (EASY HIRING) Tj ET",
        "Q"].join("\n");
    }

    // Assemble the PDF with byte accurate offsets.
    const enc = new TextEncoder();
    const objects = [];
    const add = (body) => { objects.push(body); return objects.length; };
    const fontId = add(enc.encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"));
    const boldId = add(enc.encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>"));
    let logoId = 0, badgeId = 0, watermarkStateId = 0, stampStateId = 0;
    const embedImage = (img) => {
      const imageObject = (part, colorSpace, extra) => {
        const head = enc.encode("<< /Type /XObject /Subtype /Image /Width " + img.width + " /Height " + img.height +
          " /ColorSpace " + colorSpace + " /BitsPerComponent 8" + part.filter + " /Length " + part.bytes.length + (extra || "") + " >>\nstream\n");
        const tail = enc.encode("\nendstream");
        const body = new Uint8Array(head.length + part.bytes.length + tail.length);
        body.set(head, 0); body.set(part.bytes, head.length); body.set(tail, head.length + part.bytes.length);
        return add(body);
      };
      const alphaId = imageObject(img.alpha, "/DeviceGray");
      return imageObject(img.rgb, "/DeviceRGB", " /SMask " + alphaId + " 0 R");
    };
    if (logo) {
      logoId = embedImage(logo);
      watermarkStateId = add(enc.encode("<< /Type /ExtGState /ca 0.08 /CA 0.08 >>"));
      stampStateId = add(enc.encode("<< /Type /ExtGState /ca 0.94 /CA 0.94 >>"));
    }
    if (badge) badgeId = embedImage(badge);
    if (!stampStateId) stampStateId = add(enc.encode("<< /Type /ExtGState /ca 0.94 /CA 0.94 >>"));
    const pageIds = [];
    const pageObjectIndexes = [];
    pages.forEach((page, pageIndex) => {
      const footer = "BT /F1 9 Tf 0.45 0.52 0.60 rg " + M + " 34 Td (Easy Hiring Pakistan, private office record, page " +
        (pageIndex + 1) + " of " + pages.length + ") Tj ET";
      const watermark = logo ? "q /GSWM gs 340 0 0 340 " + ((W - 340) / 2) + " 240 cm /Logo Do Q" : "";
      let content = (page.image ? "" : watermark + "\n") + page.ops.join("\n") + "\n" + footer;
      let xobjects = (logo ? "/Logo " + logoId + " 0 R " : "") + (badge ? "/Badge " + badgeId + " 0 R " : "");
      let resources = "";
      if (page.image) {
        const img = page.image;
        const maxW = W - M * 2, maxH = H - 190;
        const scale = Math.min(maxW / img.width, maxH / img.height);
        const dw = img.width * scale, dh = img.height * scale;
        const dx = (W - dw) / 2, dy = 64 + (maxH - dh) / 2;
        const head = enc.encode("<< /Type /XObject /Subtype /Image /Width " + img.width + " /Height " + img.height +
          " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + img.bytes.length + " >>\nstream\n");
        const tail = enc.encode("\nendstream");
        const body = new Uint8Array(head.length + img.bytes.length + tail.length);
        body.set(head, 0); body.set(img.bytes, head.length); body.set(tail, head.length + img.bytes.length);
        const imageId = add(body);
        content += "\nq " + dw.toFixed(1) + " 0 0 " + dh.toFixed(1) + " " + dx.toFixed(1) + " " + dy.toFixed(1) + " cm /Im1 Do Q";
        if (watermark) content += "\n" + watermark;
        xobjects += "/Im1 " + imageId + " 0 R ";
      }
      content += "\n" + approvalStampOps();
      resources = "<< /Font << /F1 " + fontId + " 0 R /F2 " + boldId + " 0 R >>" +
        (xobjects ? " /XObject << " + xobjects + ">>" : "") +
        " /ExtGState << " + (logo ? "/GSWM " + watermarkStateId + " 0 R " : "") + "/GSSTAMP " + stampStateId + " 0 R >>" + " >>";
      const stream = enc.encode(content);
      const contentHead = enc.encode("<< /Length " + stream.length + " >>\nstream\n");
      const contentTail = enc.encode("\nendstream");
      const contentBody = new Uint8Array(contentHead.length + stream.length + contentTail.length);
      contentBody.set(contentHead, 0); contentBody.set(stream, contentHead.length);
      contentBody.set(contentTail, contentHead.length + stream.length);
      const contentId = add(contentBody);
      pageObjectIndexes.push(objects.length);
      pageIds.push(add(enc.encode("<< /Type /Page /Parent PAGES_ID 0 R /MediaBox [0 0 " + W + " " + H +
        "] /Contents " + contentId + " 0 R /Resources " + resources + " >>")));
    });
    const pagesId = add(enc.encode("<< /Type /Pages /Kids [" + pageIds.map((id) => id + " 0 R").join(" ") + "] /Count " + pageIds.length + " >>"));
    pageObjectIndexes.forEach((i) => {
      objects[i] = enc.encode(new TextDecoder().decode(objects[i]).replace("PAGES_ID", pagesId));
    });
    const catalogId = add(enc.encode("<< /Type /Catalog /Pages " + pagesId + " 0 R >>"));
    const chunks = [enc.encode("%PDF-1.4\n")];
    let length = chunks[0].length;
    const offsets = [0];
    objects.forEach((body, i) => {
      offsets.push(length);
      const head = enc.encode((i + 1) + " 0 obj\n");
      const tail = enc.encode("\nendobj\n");
      chunks.push(head, body, tail);
      length += head.length + body.length + tail.length;
    });
    const xref = length;
    chunks.push(enc.encode("xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n" +
      offsets.slice(1).map((o) => String(o).padStart(10, "0") + " 00000 n ").join("\n") +
      "\ntrailer\n<< /Size " + (objects.length + 1) + " /Root " + catalogId + " 0 R >>\nstartxref\n" + xref + "\n%%EOF"));
    const url = URL.createObjectURL(new Blob(chunks, { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url;
    const slug = String(titleFor(row, kind)).replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase().slice(0, 60).replace(/-+$/, "");
    a.download = "easy-hiring-" + kind + "-" + (slug || "record") + ".pdf";
    // The link must be in the page for some mobile browsers to act
    // on the click, and the address must stay alive long enough
    // for a phone to finish saving a large file.
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const included = docResults.filter((r) => r.image).length;
    const missing = docResults.filter((r) => r.reason === "missing").length;
    statusEl.textContent = "PDF downloaded with complete details" +
      (docs.length ? " and " + docs.length + " document page" + (docs.length > 1 ? "s" : "") +
        " (" + included + " included as image" + (included === 1 ? "" : "s") + ")" : "") +
      (missing ? ". Warning, " + missing + " document file" + (missing > 1 ? "s were" : " was") + " not found in private storage." : ".");
  }

  adminDashboard.addEventListener("click", async (event) => {
    const save = event.target.closest("[data-save]");
    const pdf = event.target.closest("[data-pdf]");
    const doc = event.target.closest("[data-doc]");
    const del = event.target.closest("[data-delete]");
    const pvcToggle = event.target.closest("[data-pvc-toggle]");
    const pvcDownload = event.target.closest("[data-pvc-download]");
    const pvcPrint = event.target.closest("[data-pvc-print]");
    const profileToggle = event.target.closest("[data-profile-toggle]");
    const profileSave = event.target.closest("[data-profile-save]");
    try {
      if (save) {
        const [kind, index] = save.dataset.save.split(":");
        const row = kind === "client" ? clients[index] : staff[index];
        const table = kind === "client" ? "client_requirements" : "staff_applications";
        // The same record is rendered in its main list and again in
        // New or pending with the same index. Read the controls in
        // the exact card whose save button was pressed, never the
        // first matching hidden copy elsewhere in the dashboard.
        const article = save.closest(".admin-card");
        const value = article.querySelector('[data-status="' + kind + ":" + index + '"]').value;
        const verifiedEl = kind === "staff" ? article.querySelector('[data-verified="staff:' + index + '"]') : null;
        const verified = verifiedEl && ["approved", "placed"].includes(value) ? verifiedEl.checked : false;
        save.disabled = true;
        const payload = kind === "staff" ? { status: value, verified_badge: verified, needs_review: false, edited_at: null } : { status: value, needs_review: false, edited_at: null };
        // Remove the packed edit marker line in the same save, so
        // the red edited alert cannot come back on the next load
        // after the office approves the edited profile or job.
        const textField = kind === "staff" ? "experience" : "description";
        const cleanedText = String(row[textField] || "").split("\n").filter((line) => !line.startsWith("Edited, office review needed:")).join("\n");
        if (cleanedText !== String(row[textField] || "")) payload[textField] = cleanedText;
        const wasEdited = Boolean(row.needs_review) || textField in payload;
        const savedFields = kind === "staff" ? "id,status,verified_badge" : "id,status";
        let result = await supabase.from(table).update(payload).eq("id", row.id).select(savedFields);
        let badgeNote = "";
        for (let attempt = 0; attempt < 4 && result.error; attempt++) {
          const column = unknownColumn(result.error);
          if (!column || !(column in payload)) break;
          delete payload[column];
          if (column === "verified_badge") badgeNote = " Verified badge option needs the database update before it can save.";
          result = await supabase.from(table).update(payload).eq("id", row.id).select(column === "verified_badge" ? "id,status" : savedFields);
        }
        if (result.error) throw result.error;
        if (!result.data || !result.data.length) throw new Error("Status could not be saved for this record.");
        if (result.data[0].status !== value) throw new Error("Status save returned " + statusLabel(result.data[0].status || "pending") + " instead of " + statusLabel(value) + ". Please refresh records and try again.");
        if (kind === "staff" && !badgeNote && Boolean(result.data[0].verified_badge) !== verified) throw new Error("Badge save did not match the tick box. Please refresh records and try again.");
        row.status = value;
        row.needs_review = false;
        row.edited_at = null;
        if (textField in payload) row[textField] = payload[textField];
        if (kind === "staff" && !badgeNote) row.verified_badge = verified;
        statusEl.textContent = "Status saved as " + statusLabel(value) + "." +
          (kind === "staff" && value === "approved" ? (verified ? " This profile now shows on the main display with the green Verified Staff badge." : " This profile now shows on the main display with the yellow Approved profile badge.") : kind === "staff" && value === "placed" ? " This profile now shows on the Staff Status page with safe public details only." : kind === "staff" && ["rejected", "blacklisted"].includes(value) ? " This profile is hidden from public display and counted without a name." : "") +
          (kind === "client" ? (["placed", "closed"].includes(value) ? " This job is now hidden from the New Jobs display." : " This job shows on the New Jobs display with client name and contact details hidden.") : "") +
          (wasEdited ? " The red edited review alert is cleared." : "") +
          badgeNote;
        render(false);
      } else if (profileToggle) {
        const article = profileToggle.closest(".admin-card");
        const box = article && article.querySelector("[data-profile-edit-box]");
        if (box) {
          box.hidden = !box.hidden;
          profileToggle.textContent = box.hidden ? "Edit staff profile" : "Hide profile edit";
          if (!box.hidden) box.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } else if (profileSave) {
        const index = Number(profileSave.dataset.profileSave);
        const row = staff[index];
        const article = profileSave.closest(".admin-card");
        const field = (name) => {
          const el = article && article.querySelector('[data-profile-field="' + name + '"]');
          return el ? el.value.trim() : "";
        };
        const values = {};
        ["full_name", "role_applied", "office_job_name", "duty_preference", "expected_salary", "qualifications", "experience", "area", "home_city", "job_city", "age", "date_of_birth", "phone", "email", "cnic", "guardian_name", "guarantor_name", "guarantor_relation", "guarantor_phone", "reference_name", "reference_phone"].forEach((name) => { values[name] = field(name); });
        if (!values.full_name || !values.role_applied || !values.experience || !values.qualifications || !values.area || !values.home_city || !values.job_city) throw new Error("Please fill name, category, experience, qualifications, area, home district and want job district before saving.");
        profileSave.disabled = true;
        profileSave.textContent = "Saving profile details";
        const replacements = {
          "Qualifications": values.qualifications,
          "Office job name": values.office_job_name,
          "Duty preference": values.duty_preference,
          "Father or spouse name": values.guardian_name,
          "Age": values.age,
          "From home city": values.home_city,
          "Want job in city": values.job_city,
          "City": values.job_city,
          "Area": values.area,
          "Mobile": values.phone,
          "Email": values.email,
          "Guarantor name": values.guarantor_name,
          "Guarantor relation": values.guarantor_relation,
          "Guarantor phone": values.guarantor_phone,
          "Reference introduced by": values.reference_name,
          "Reference phone": values.reference_phone
        };
        const seen = new Set();
        const experienceParts = String(row.experience || "").split("\nQualifications:");
        const packedSource = experienceParts.length > 1
          ? ["Qualifications:" + experienceParts.slice(1).join("\nQualifications:")]
          : String(row.experience || "").split("\n").filter((line) => /^(Office job name|Duty preference|Father or spouse name|Age|From home city|Want job in city|City|Area|Mobile|Email|Guarantor name|Guarantor relation|Guarantor phone|Reference introduced by|Reference phone|Location latitude|Location longitude|Location accuracy metres|Location captured at):/.test(line));
        const packedLines = packedSource.join("\n").split("\n").filter((line) => {
          const match = line.match(/^([^:]+):/);
          return match && !line.startsWith("Edited, office review needed:");
        }).map((line) => {
          const key = line.slice(0, line.indexOf(":")).trim();
          if (Object.prototype.hasOwnProperty.call(replacements, key)) {
            seen.add(key);
            return replacements[key] ? key + ": " + replacements[key] : "";
          }
          return line;
        }).filter(Boolean);
        Object.entries(replacements).forEach(([key, value]) => {
          if (value && !seen.has(key)) packedLines.push(key + ": " + value);
        });
        const nameParts = values.full_name.split(" ").filter(Boolean);
        const payload = {
          full_name: values.full_name,
          first_name: nameParts[0] || "",
          second_name: nameParts.slice(1).join(" "),
          role_applied: values.role_applied,
          office_job_name: values.office_job_name || null,
          duty_preference: values.duty_preference || null,
          expected_salary: values.expected_salary ? Number(String(values.expected_salary).replace(/[^0-9.]/g, "")) : null,
          experience: [values.experience, ...packedLines].filter(Boolean).join("\n"),
          qualifications: values.qualifications,
          area: values.area,
          home_city: values.home_city,
          job_city: values.job_city,
          city: values.job_city,
          age: values.age ? Number(values.age) : null,
          date_of_birth: values.date_of_birth || null,
          phone: values.phone,
          email: values.email,
          cnic: values.cnic,
          guardian_name: values.guardian_name,
          guarantor_name: values.guarantor_name,
          guarantor_relation: values.guarantor_relation,
          guarantor_phone: values.guarantor_phone,
          reference_name: values.reference_name,
          reference_phone: values.reference_phone || null
        };
        let result = await supabase.from("staff_applications").update(payload).eq("id", row.id).select("id,full_name,role_applied");
        for (let attempt = 0; attempt < 4 && result.error; attempt++) {
          const column = unknownColumn(result.error);
          if (!column || !(column in payload)) break;
          delete payload[column];
          result = await supabase.from("staff_applications").update(payload).eq("id", row.id).select("id,full_name,role_applied");
        }
        if (result.error) throw result.error;
        if (!result.data || !result.data.length) throw new Error("Profile details could not be saved for this record.");
        if (result.data[0].full_name !== payload.full_name || result.data[0].role_applied !== payload.role_applied) throw new Error("Profile save did not match the edited details. Please refresh records and try again.");
        Object.assign(row, payload);
        statusEl.hidden = false;
        statusEl.textContent = "Profile details saved for " + titleFor(row, "staff") + ". Corrected staff record now shows on the profile.";
        render(false);
      } else if (del) {
        const [kind, index] = del.dataset.delete.split(":");
        const row = kind === "client" ? clients[index] : staff[index];
        const name = titleFor(row, kind);
        if (!window.confirm("Delete " + name + " permanently. This removes the record from admin, main display, Staff Status and counts. This cannot be undone.")) return;
        if (!window.confirm("Final confirm. Delete " + name + " now.")) return;
        del.disabled = true;
        del.textContent = "Deleting";
        const table = kind === "client" ? "client_requirements" : "staff_applications";
        const { data, error } = await supabase.from(table).delete().eq("id", row.id).select("id");
        if (error) throw error;
        if (!data || !data.length) throw new Error("Delete was blocked. Please run the admin delete database update, then try again.");
        if (kind === "staff") {
          const paths = docPaths(row).map((d) => d.path).filter(Boolean);
          if (paths.length) { try { await supabase.storage.from("documents").remove(paths); } catch (e) {} }
          staff.splice(index, 1);
        } else clients.splice(index, 1);
        statusEl.textContent = name + " deleted permanently. It no longer shows in admin, main display, Staff Status or counts.";
        render(false);
      } else if (pvcToggle) {
        const index = pvcToggle.dataset.pvcToggle;
        const article = pvcToggle.closest(".admin-card");
        const box = article && article.querySelector('[data-pvc-box="' + index + '"]');
        if (box) {
          box.hidden = !box.hidden;
          pvcToggle.textContent = box.hidden ? "Employee PVC card" : "Hide PVC card";
          if (!box.hidden) await loadPvcPhoto(staff[index], index, article);
        }
      } else if (pvcDownload) {
        const [side, index] = pvcDownload.dataset.pvcDownload.split(":");
        pvcDownload.disabled = true;
        await downloadPvc(staff[index], index, side, pvcDownload.closest(".admin-card"));
        pvcDownload.disabled = false;
      } else if (pvcPrint) {
        const index = pvcPrint.dataset.pvcPrint;
        pvcPrint.disabled = true;
        await printPvc(staff[index], index, pvcPrint.closest(".admin-card"));
        pvcPrint.disabled = false;
      } else if (pdf) {
        const [kind, index] = pdf.dataset.pdf.split(":");
        pdf.disabled = true;
        await downloadPdf(kind === "client" ? clients[index] : staff[index], kind);
        pdf.disabled = false;
      } else if (doc) {
        const [index, docIndex] = doc.dataset.doc.split(":");
        const path = docPaths(staff[index])[docIndex].path;
        doc.disabled = true;
        const win = window.open("", "_blank");
        if (!win) throw new Error("Please allow pop ups to open this document.");
        win.document.write("<p style='font-family:Arial,sans-serif;padding:24px'>Opening document.</p>");
        const { data, error } = await supabase.storage.from("documents").createSignedUrl(path, 3600);
        if (error || !data || !data.signedUrl) { win.close(); throw error || new Error("Document link could not be created."); }
        win.location.replace(data.signedUrl);
        doc.disabled = false;
      }
    } catch (error) {
      statusEl.hidden = false;
      statusEl.textContent = "That action did not work. " + ((error && error.message) || "Please try again.");
      if (save) save.disabled = false;
      if (pdf) pdf.disabled = false;
      if (doc) doc.disabled = false;
      if (pvcDownload) pvcDownload.disabled = false;
      if (pvcPrint) pvcPrint.disabled = false;
      if (del) { del.disabled = false; del.textContent = del.dataset.delete.startsWith("staff:") ? "Delete this profile" : "Delete this record"; }
      if (profileSave) { profileSave.disabled = false; profileSave.textContent = "Save profile details"; }
    }
  });
  searchEl.addEventListener("input", render);
  document.getElementById("admin-refresh").addEventListener("click", () => { loadPresence(); load().catch((e) => { statusEl.textContent = "Records could not load. " + e.message; }); });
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
      await loadPresence();
      if (presenceTimer) clearInterval(presenceTimer);
      presenceTimer = setInterval(loadPresence, 30000);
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
  const statusLabel = (st) => st === "placed" ? "Hired" : label(st);
  function card(row, kind) {
    const skip = new Set(["id", "client_id", "applicant_id", "requirement_id", "documents", "document_path", "status", "created_at", "updated_at", "cnic", "date_of_birth", "guarantor_phone", "location_latitude", "location_longitude", "location_accuracy", "location_captured_at", "first_name", "second_name", "preferred_age_min", "preferred_age_max", "submission_id", "needs_review", "edited_at"]);
    const fieldRows = Object.entries(row).filter(([k, v]) => !skip.has(k) && v != null && v !== "")
      .filter(([k]) => !(k === "employment_type" && row.duty_type))
      .filter(([k]) => !((k === "salary_min" || k === "salary_max") && row.offered_salary))
      .filter(([k]) => k !== "verified_badge")
      .filter(([k]) => !(k === "city" && kind === "staff"))
      .map(([k, v]) => [label(k), typeof v === "object" ? JSON.stringify(v) : String(v)]);
    if (row.preferred_age_min || row.preferred_age_max) {
      const age = row.preferred_age_min && row.preferred_age_max ? row.preferred_age_min + " to " + row.preferred_age_max + " years"
        : row.preferred_age_min ? row.preferred_age_min + " years and above" : "Up to " + row.preferred_age_max + " years";
      const salaryIndex = fieldRows.findIndex(([k]) => k === "Offered Salary");
      fieldRows.splice(salaryIndex >= 0 ? salaryIndex + 1 : fieldRows.length, 0, ["Preferred age", age]);
    }
    if (kind === "staff") {
      const packedAcc = (t) => { const l = String(row.experience || "").split("\n").find((x) => x.startsWith(t + ":")); return l ? l.slice(t.length + 1).trim() : ""; };
      const refName = row.reference_name || packedAcc("Reference introduced by");
      const refPhone = row.reference_phone || packedAcc("Reference phone");
      if (refName && !fieldRows.some(([k]) => k === "Reference Name")) fieldRows.push(["Reference, introduced by", refName]);
      if (refPhone && !fieldRows.some(([k]) => k === "Reference Phone")) fieldRows.push(["Reference phone", refPhone]);
    }
    const fields = fieldRows.map(([k, v]) => '<div class="admin-field"><strong>' + esc(k) + "</strong><span>" + esc(v) + "</span></div>").join("");
    const statusNote = kind === "client"
      ? (row.status === "pending" ? "Your edited requirement is with our office for review. It will show on New Jobs again after the office approves it." : ["placed", "closed"].includes(row.status) ? "This job is hidden from the New Jobs display." : "This job shows on the New Jobs display with your name and contact details hidden.")
      : (row.status === "approved" ? (row.verified_badge ? "Your profile shows on the main display with the green Verified Staff badge." : "Your profile shows on the main display with the yellow Approved profile badge.") : row.status === "placed" ? "Congratulations. Your profile now shows on the Staff Status page with safe public details only." : "Your profile is with our office for review. The badge stays removed until the office approves your profile again.");
    const title = row.title || row.role_needed || row.role_applied || (kind === "client" ? "Staff requirement" : "Job application");
    const when = row.created_at ? new Date(row.created_at).toLocaleString() : "";
    const edit = kind === "client" ? "../hire/?edit=" + encodeURIComponent(row.id) : "../apply/?edit=" + encodeURIComponent(row.id);
    return '<article class="admin-card"><div class="admin-card-head"><div><h3>' + esc(title) + '</h3><p class="admin-meta">Submitted ' + esc(when) + '</p></div><span class="admin-badge">' + esc(statusLabel(row.status || (kind === "client" ? "open" : "pending"))) + '</span></div><p class="admin-note">' + esc(statusNote) + '</p><div class="admin-fields">' + fields + '</div><div class="admin-actions"><a class="admin-doc" href="' + edit + '">Edit and resubmit</a></div></article>';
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



// Public share buttons for staff profiles and client jobs. Only safe
// public details go in the share text. No phone, email, CNIC, home
// address, client name or document detail is ever included. The link
// points to the exact card on its listing page.
function cleanShareDetail(text) {
  return String(text || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(client name|area|timings|duty type|duty preference|offered salary|expected salary|preferred age|start date|mobile|phone|email|cnic|date of birth|father or spouse name|guardian name|guarantor name|guarantor relation|guarantor phone|reference introduced by|reference phone|location latitude|location longitude|location accuracy metres|location captured at|edited, office review needed)\s*:/i.test(line))
    .join(" ")
    .replace(/\b(client name|mobile|phone|email|cnic)\s*:\s*[^.\n]*/gi, "")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "")
    .replace(/\b\d{5}-\d{7}-\d\b/g, "")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, 220);
}
function shareDutyLine(duty, timings) {
  const clean = (v) => String(v || "").replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
  let dutyText = clean(duty);
  let timingText = clean(timings);
  if (/^24\s*\/\s*7$/i.test(timingText)) timingText = "";
  if (/live\s*in/i.test(dutyText) && !/24\s*hours/i.test(dutyText)) dutyText = dutyText.replace(/live\s*in/i, "Live in (24 hours)");
  if (dutyText && timingText && dutyText.toLowerCase().includes(timingText.toLowerCase())) timingText = "";
  return [dutyText, timingText].filter(Boolean).join(", ");
}
function shareSalaryLine(label, value) {
  const raw = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (!raw) return "";
  const number = Number(raw.replace(/[^0-9.]/g, ""));
  if (number > 0 && /^rs\.?\s*[\d,]+(?:\s*(?:per month|\/month|monthly))?$/i.test(raw)) return label + " Rs " + number.toLocaleString("en-PK");
  if (number > 0 && /^[\d,]+$/.test(raw)) return label + " Rs " + number.toLocaleString("en-PK");
  return label + " " + raw.replace(/^rs\.?\s*/i, "Rs ");
}
const WA_CHANNEL_URL = "https://whatsapp.com/channel/0029VbEIZLPFi8xVO1z95a1A";
function shareButton(title, text, url, dup) {
  const escAttr = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  return '<button class="btn alt share-btn" type="button" data-share-title="' + escAttr(title) + '" data-share-text="' + escAttr(text) + '" data-share-url="' + escAttr(url) + '"' + (dup ? ' tabindex="-1"' : "") + '>Share</button>';
}
document.addEventListener("click", async (event) => {
  const btn = event.target && event.target.closest ? event.target.closest(".share-btn") : null;
  if (!btn) return;
  const data = { title: btn.dataset.shareTitle || "Easy Hiring Pakistan", text: btn.dataset.shareText || "", url: btn.dataset.shareUrl || window.location.href };
  const original = btn.textContent;
  try {
    if (navigator.share) { await navigator.share(data); return; }
    throw new Error("share unavailable");
  } catch (error) {
    if (error && error.name === "AbortError") return;
    try {
      await navigator.clipboard.writeText(data.text + "\n" + data.url);
      btn.textContent = "Link copied";
    } catch (copyError) {
      btn.textContent = "Copy this link";
      window.prompt("Copy this share link", data.url);
    }
    setTimeout(() => { btn.textContent = original; }, 2500);
  }
});
// When a shared link opens, bring the exact card into view and mark
// it clearly once the public cards have loaded.
(function highlightSharedCard() {
  let id=""; try { id=decodeURIComponent((window.location.hash||"").slice(1)); } catch(e) { id=""; }
  if (!/^(staff-profile|job)-/.test(id)) return;
  let tries = 0;
  const timer = setInterval(() => {
    const el = document.getElementById(id);
    tries++;
    if (el) {
      clearInterval(timer);
      el.classList.add("share-target");
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    } else if (tries > 20) clearInterval(timer);
  }, 500);
})();

// Public approved staff display for the homepage slider, Staff
// Profiles filters and category pages. Reads only the safe public
// view. Private details are never requested here.
(function publicStaffDisplay() {
  const track = document.getElementById("home-staff-track");
  const grid = document.getElementById("public-staff-grid");
  const categoryBox = document.querySelector("[data-staff-category]");
  const categoryGrid = document.getElementById("category-staff-grid");
  const hiredGrid = document.getElementById("hired-grid");
  const miniTrack = document.getElementById("start-profiles-track");
  if ((!track && !grid && !categoryGrid && !hiredGrid && !miniTrack) || !configured) return;
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const norm = (v) => String(v || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  const aliases = {
    "nursing": ["nursing staff", "nurse", "nursing"],
    "patient-attendant": ["patient attendants", "patient attendant", "attendant"],
    "elder-care": ["elder care", "elderly care"],
    "maid": ["house maids", "house maid", "maid", "housemaid"],
    "babysitter": ["babysitter and nannies", "babysitter and nanny", "babysitter", "nanny", "nannies"],
    "cook": ["chef and cook", "chef", "cook", "house cook"],
    "batman": ["batman and helper", "batman", "helper"],
    "driver": ["driver"],
    "security-guards": ["security guards", "security guard", "watchman"],
    "office-staff": ["office staff", "receptionist", "data entry operator", "office boy", "sweeper", "graphic designer"],
    "couple-job": ["couple job", "couple", "husband and wife"],
    "online-quran-teachers": ["online quran teachers", "online quran teacher", "quran teacher"],
    "beauticians": ["beauticians", "beautician"]
  };
  function categoryMatches(row, slug) {
    if (!slug) return true;
    const role = norm(row.role_applied);
    return (aliases[slug] || []).some((x) => role === norm(x) || role.includes(norm(x)));
  }
  function rangeMatches(value, range) {
    if (!range) return true;
    const n = Number(String(value == null ? "" : value).replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return false;
    const parts = range.split("-");
    const min = Number(parts[0] || 0);
    const max = parts[1] ? Number(parts[1]) : Infinity;
    return n >= min && n <= max;
  }
  function cleanExperience(text) {
    return String(text || "").split(/\n+/).map((line) => line.trim())
      .filter((line) => line && !/^(qualifications|office job name|duty preference|from home city|want job in city|father or spouse name|guardian name|age|city|area|mobile|phone|email|cnic|date of birth|guarantor name|guarantor relation|guarantor phone|reference introduced by|reference phone|location latitude|location longitude|location accuracy metres|location captured at)\s*:/i.test(line))
      .join(" ").replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "")
      .replace(/\b\d{5}-\d{7}-\d\b/g, "").replace(/\+?\d[\d\s-]{8,}\d/g, "")
      .replace(/\s{2,}/g, " ").trim().slice(0, 280);
  }
  let clientIdentity = { name: "", city: "" };
  let stampSeq = 0;
  function assetPrefix() {
    const script = document.querySelector('script[src*="supabase-app.js"]');
    const src = script ? script.getAttribute("src") || "" : "";
    return src.replace(/supabase-app\.js.*$/, "");
  }
  function packedLine(row, labelText) {
    const line = String(row.experience || "").split("\n").find((l) => l.startsWith(labelText + ":"));
    return line ? line.slice(labelText.length + 1).trim() : "";
  }
  // Professional round approval stamp, curved Approved text on top,
  // Verified Badge below and the office logo in the centre. Green
  // only for verified profiles, amber for approved profiles whose
  // Verified badge has not been added yet.
  function approvalStamp(row) {
    const verified = Boolean(row.verified_badge);
    const file = verified ? "images/approved-verified-badge.png" : "images/approved-profile-badge.png?v=20261225c";
    const label = verified ? "Approved, Verified Badge stamp" : "Approved profile stamp";
    return '<span class="approval-stamp ' + (verified ? "verified" : "approved") + '" role="img" aria-label="' + label + '">' +
      '<img src="' + assetPrefix() + file + '" alt="' + label + '" title="' + label + '" width="640" height="640" loading="lazy"></span>';
  }
  function card(row, dup, hired) {
    const name = row.full_name || (hired ? "Hired staff profile" : "Approved staff profile");
    const role = row.role_applied || "Staff";
    const badge = hired
      ? '<span class="badge hired">&#10003; Hired</span>' + (row.verified_badge ? ' <span class="badge verified">&#10003; Verified Staff</span>' : "")
      : row.verified_badge ? '<span class="badge verified">&#10003; Verified Staff</span>' : '<span class="badge approved">Approved profile</span>';
    const salary = Number(String(row.expected_salary || "").replace(/[^0-9.]/g, ""));
    const lines = [["Role", role], ["Office job name", row.office_job_name || packedLine(row, "Office job name")], ["Duty preference", row.duty_preference || packedLine(row, "Duty preference")], ["From", row.home_city || packedLine(row, "From home city")], ["Want job in", row.job_city || packedLine(row, "Want job in city") || row.city], ["Age", row.age], ["Qualifications", row.qualifications], ["Experience", cleanExperience(row.experience)], ["Expected salary", salary ? "Rs " + salary.toLocaleString("en-PK") : ""]]
      .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "");
    const waText = encodeURIComponent("Assalamualaikum\nI am " + (clientIdentity.name || "........") + " From " + (clientIdentity.city || "........") + "\nI want to Hire the " + role + " profile " + name + " from Easy Hiring Pakistan. Please contact me back to initiate the hiring process of the said Staff.");
    const shareUrl = "https://www.easyhiringpakistan.com/worker-profiles/#staff-profile-" + encodeURIComponent(row.id || "");
    const wantCity = row.job_city || packedLine(row, "Want job in city") || row.city;
    const shareText = [
      name + ", " + role + (wantCity ? " available for work in " + wantCity : ""),
      shareDutyLine(row.duty_preference || packedLine(row, "Duty preference"), ""),
      shareSalaryLine("Expected salary", salary || row.expected_salary),
      cleanShareDetail(row.experience),
      row.verified_badge ? "Verified Staff at Easy Hiring Pakistan" : "Approved profile at Easy Hiring Pakistan",
      "Contact details stay protected. Enquiry happens through our office.",
      "Follow Easy Hiring Pakistan on WhatsApp Channel for new jobs and staff updates " + WA_CHANNEL_URL
    ].filter(Boolean).join("\n");
    const share = shareButton(name + ", " + role, shareText, shareUrl, dup);
    const footer = hired
      ? '<p>Hired through Easy Hiring Pakistan. Contact details stay protected.</p><p class="card-actions">' + share + "</p>"
      : '<p>Contact details stay protected. Select this profile and our office will guide the next step.</p><p class="card-actions"><a class="btn" href="https://wa.me/923358553964?text=' + waText + '"' + (dup ? ' tabindex="-1"' : "") + '>Select This Profile on WhatsApp</a>' + share + "</p>";
    return '<article class="card job-card public-staff-card' + (dup ? " dup" : "") + '"' + (dup ? ' aria-hidden="true"' : ' id="staff-profile-' + esc(row.id || "") + '"') + ">" + approvalStamp(row) + badge + "<h3>" + esc(name) + "</h3><p>" +
      lines.map(([k, v]) => "<strong>" + esc(k) + "</strong> " + esc(v)).join("<br>") +
      "</p>" + footer + "</article>";
  }

  // Start Here mini slide, real approved profiles only from the safe
  // public view, fast slide, no contact details.
  function miniCard(row, dup) {
    const salary = Number(String(row.expected_salary || "").replace(/[^0-9.]/g, ""));
    const badge = row.verified_badge ? '<span class="mini-badge verified">Verified Staff</span>' : '<span class="mini-badge approved">Approved profile</span>';
    const sub = [row.role_applied, (row.home_city || packedLine(row, "From home city") ? "From " + (row.home_city || packedLine(row, "From home city")) : ""), (row.job_city || packedLine(row, "Want job in city") || row.city ? "Want job in " + (row.job_city || packedLine(row, "Want job in city") || row.city) : ""), salary ? "Rs " + salary.toLocaleString("en-PK") : ""].filter(Boolean).join(", ");
    return '<div class="slide-card"' + (dup ? ' aria-hidden="true"' : "") + '>' + badge + "<strong>" + esc(row.full_name || "Approved staff profile") + "</strong><span>" + esc(sub) + "</span></div>";
  }
  function emptyCard(title, text) {
    return '<div class="card"><span class="badge approved">No matching profile yet</span><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><p><a class="btn" href="https://wa.me/923358553964?text=' + encodeURIComponent("Assalamualaikum, I am looking for staff through Easy Hiring Pakistan. Please guide me about available approved profiles.") + '">Ask Our Office on WhatsApp</a></p></div>';
  }
  function signUpPrompt(role) {
    const isCategory = Boolean(categoryGrid);
    const prefix = isCategory ? "../../" : "../";
    const next = isCategory && categoryBox ? "categories/" + categoryBox.getAttribute("data-staff-category") : "worker-profiles";
    const title = role === "staff" ? "Client sign in is needed for staff filters" : "Sign up as a client to filter staff";
    const text = role === "staff"
      ? "You are signed in with a staff account. Staff profile filters are for clients, so please sign in with a client account to search approved staff by category, salary, age and city."
      : "Approved staff filters are for signed in clients. Please sign up first as a client, then sign in with the same account to search by category, salary, age and city.";
    return '<div class="card"><span class="badge approved">Client account needed</span><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><p><a class="btn" href="' + prefix + 'sign-up/?next=' + encodeURIComponent(next) + '&role=client">Sign Up</a> <a class="btn alt" href="' + prefix + 'sign-in/?next=' + encodeURIComponent(next) + '&role=client">Sign In</a></p></div>';
  }
  async function clientAccess() {
    const gated = Boolean(grid || categoryGrid);
    try {
      const supabase = await getClient();
      const user = supabase ? await currentUser(supabase) : null;
      if (!user) return { allowed: !gated, role: "" };
      const meta = user.user_metadata || {};
      let profile = null;
      try {
        const { data } = await supabase.from("profiles").select("role,full_name,first_name,second_name,city").eq("id", user.id).maybeSingle();
        profile = data;
      } catch (error) {}
      if (!profile) {
        try {
          const { data } = await supabase.from("profiles").select("role,full_name,city").eq("id", user.id).maybeSingle();
          profile = data;
        } catch (error) {}
      }
      profile = profile || {};
      const role = profile.role || meta.role || "";
      clientIdentity = {
        name: profile.full_name || [profile.first_name || meta.first_name, profile.second_name || meta.second_name].filter(Boolean).join(" ") || meta.full_name || "",
        city: profile.city || meta.city || ""
      };
      return { allowed: !gated || role === "client" || role === "admin", role: role || "" };
    } catch (error) {
      return { allowed: !gated, role: "" };
    }
  }
  const staffSelect = "id,full_name,role_applied,office_job_name,duty_preference,home_city,job_city,city,age,qualifications,experience,expected_salary,verified_badge,created_at";
  const staffSelectOld = "id,full_name,role_applied,city,age,qualifications,experience,expected_salary,verified_badge,created_at";
  const url = config.url + "/rest/v1/public_staff_profiles?select=" + staffSelect + "&order=created_at.desc&limit=100";
  const urlOld = config.url + "/rest/v1/public_staff_profiles?select=" + staffSelectOld + "&order=created_at.desc&limit=100";
  function fetchRows(primary, fallback) {
    const headers = { apikey: config.anonKey, Authorization: "Bearer " + config.anonKey };
    return fetch(primary, { headers }).then((res) => res.ok ? res.json() : fetch(fallback, { headers }).then((r) => (r.ok ? r.json() : [])));
  }
  if (hiredGrid || document.getElementById("status-available-count")) {
    const setCount = (id, value) => { const el = document.getElementById(id); if (el) el.textContent = Number(value || 0).toLocaleString("en-PK"); };
    // Open Job Vacancies uses the same safe public view as New Jobs.
    // Plain id fetch with the same headers as the staff counts that
    // load reliably, plus timeout, retries and a clear fallback, so
    // the card can never stay stuck on loading dots. The earlier
    // exact count request used extra Prefer and Range headers and
    // its failure path left the dots forever.
    const openJobsEl = document.getElementById("status-open-jobs-count");
    const openJobsFallback = () => {
      if (openJobsEl && openJobsEl.textContent.trim() === "...") {
        openJobsEl.textContent = "—";
        openJobsEl.setAttribute("aria-label", "Job vacancies count unavailable, please refresh");
      }
    };
    const fetchOpenJobsOnce = () => {
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
      return fetch(config.url + "/rest/v1/public_job_listings?select=id&limit=1000", {
        headers: { apikey: config.anonKey, Authorization: "Bearer " + config.anonKey },
        signal: controller ? controller.signal : undefined
      })
        .then((res) => {
          if (!res.ok) throw new Error("open jobs unavailable");
          return res.json();
        })
        .then((rows) => {
          if (!Array.isArray(rows)) throw new Error("open jobs unavailable");
          setCount("status-open-jobs-count", rows.length);
          if (openJobsEl) openJobsEl.removeAttribute("aria-label");
        })
        .finally(() => { if (timer) clearTimeout(timer); });
    };
    const fetchOpenJobs = (attempt) => fetchOpenJobsOnce().catch(() => {
      if (attempt >= 3) { openJobsFallback(); return null; }
      return new Promise((resolve) => setTimeout(resolve, attempt * 1200)).then(() => fetchOpenJobs(attempt + 1));
    });
    if (openJobsEl) {
      fetchOpenJobs(1);
      // Watchdog, dots must never remain even if a request hangs.
      setTimeout(openJobsFallback, 20000);
    }
    fetch(config.url + "/rest/v1/public_staff_status_counts?select=available_count,verification_pending_count,hired_count,rejected_count,blacklisted_count", { headers: { apikey: config.anonKey, Authorization: "Bearer " + config.anonKey } })
      .then((res) => res.ok ? res.json() : [])
      .then((rows) => {
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row) throw new Error("counts unavailable");
        setCount("status-available-count", row.available_count);
        setCount("status-pending-count", row.verification_pending_count);
        setCount("status-hired-count", row.hired_count);
        setCount("status-rejected-count", row.rejected_count);
        setCount("status-blacklisted-count", row.blacklisted_count);
      })
      .catch(() => {
        // Before the counts SQL runs, show only counts that can be
        // read from safe public views. Other groups stay at zero
        // rather than exposing names or private rows.
        Promise.all([fetchRows(url, urlOld), fetchRows(config.url + "/rest/v1/public_hired_profiles?select=id", config.url + "/rest/v1/public_hired_profiles?select=id")]).then(([available, hired]) => {
          setCount("status-available-count", Array.isArray(available) ? available.length : 0);
          setCount("status-pending-count", "-");
          setCount("status-hired-count", Array.isArray(hired) ? hired.length : 0);
          setCount("status-rejected-count", "-");
          setCount("status-blacklisted-count", "-");
        });
      });
    if (hiredGrid) {
    const hiredUrl = config.url + "/rest/v1/public_hired_profiles?select=" + staffSelect.replace("expected_salary,", "") + "&order=created_at.desc&limit=100";
    const hiredUrlOld = config.url + "/rest/v1/public_hired_profiles?select=" + staffSelectOld.replace("expected_salary,", "") + "&order=created_at.desc&limit=100";
    fetchRows(hiredUrl, hiredUrlOld)
      .then((rows) => {
        rows = Array.isArray(rows) ? rows : [];
        const note = document.getElementById("hired-note");
        if (rows.length) {
          hiredGrid.innerHTML = rows.map((r) => card(r, false, true)).join("");
          if (note) note.textContent = rows.length + (rows.length === 1 ? " hired profile is" : " hired profiles are") + " shown here with safe public details only. Phone numbers, CNIC details, home addresses and documents stay protected.";
        } else {
          hiredGrid.innerHTML = '<div class="card"><span class="badge hired">Hired staff</span><h3>No hired profile is shown yet</h3><p>When our office marks a staff profile as Hired, it will appear here automatically with safe public details only.</p><p><a class="btn" href="../apply/">Apply as Worker</a> <a class="btn alt" href="../hire/">Hire Staff</a></p></div>';
          if (note) note.textContent = "Hired profiles appear here automatically when our office marks staff as Hired. Safe public details only are shown.";
        }
      })
      .catch(() => {
        hiredGrid.innerHTML = '<div class="card"><span class="badge hired">Hired staff</span><h3>Hired profiles could not load</h3><p>Please refresh this page or ask our office on WhatsApp.</p></div>';
      });
    }
  }
  clientAccess().then((access) => {
    if (!access.allowed) {
      if (grid) {
        grid.innerHTML = signUpPrompt(access.role);
        document.querySelectorAll(".staff-filters select, .staff-filters button").forEach((el) => { el.disabled = true; });
        const count = document.getElementById("staff-filter-count");
        if (count) count.textContent = "Sign up as a client to use filters";
        const note = document.getElementById("public-staff-note");
        if (note) note.textContent = "Staff filters are available to signed in clients only. Please sign up first, then sign in with the same client account.";
      }
      if (categoryGrid) {
        categoryGrid.innerHTML = signUpPrompt(access.role);
        const note = document.getElementById("category-staff-note");
        if (note) note.textContent = "Approved staff in this category are available to signed in clients only. Please sign up first, then sign in with the same client account.";
      }
      return;
    }
    return fetchRows(url, urlOld)
    .then((rows) => {
      rows = Array.isArray(rows) ? rows : [];
      if (miniTrack && rows.length) {
        const set = Array.from({ length: Math.max(1, Math.ceil(4 / rows.length)) }, () => rows).flat();
        miniTrack.innerHTML = set.map((r) => miniCard(r, false)).join("") + set.map((r) => miniCard(r, true)).join("");
        miniTrack.style.animationDuration = Math.max(12, set.length * 4) + "s";
      }
      if (track && rows.length) {
        track.innerHTML = rows.map((r) => card(r, false)).join("") + rows.map((r) => card(r, true)).join("");
        const note = document.getElementById("home-staff-note");
        if (note) note.textContent = "Approved staff profiles from our office are shown here. A green Verified Staff badge means our office completed verification. A yellow Approved profile badge means the profile is approved and the Verified badge has not been added yet. Contact details stay protected and selection happens through our office.";
      }
      if (grid) {
        const fields = {
          category: document.getElementById("staff-filter-category"),
          salary: document.getElementById("staff-filter-salary"),
          age: document.getElementById("staff-filter-age"),
          city: document.getElementById("staff-filter-city"),
          homeCity: document.getElementById("staff-filter-home-city")
        };
        const count = document.getElementById("staff-filter-count");
        const clear = document.getElementById("staff-filter-clear");
        const params = new URLSearchParams(window.location.search);
        if (fields.category && params.get("category")) fields.category.value = params.get("category");
        if (fields.salary && params.get("salary")) fields.salary.value = params.get("salary");
        if (fields.age && params.get("age")) fields.age.value = params.get("age");
        if (fields.city && params.get("city")) fields.city.value = params.get("city");
        if (fields.homeCity && params.get("from")) fields.homeCity.value = params.get("from");
        function render() {
          const matched = rows.filter((row) =>
            categoryMatches(row, fields.category && fields.category.value) &&
            rangeMatches(row.expected_salary, fields.salary && fields.salary.value) &&
            rangeMatches(row.age, fields.age && fields.age.value) &&
            (!(fields.city && fields.city.value) || norm(row.job_city || packedLine(row, "Want job in city") || row.city) === norm(fields.city.value)) &&
            (!(fields.homeCity && fields.homeCity.value) || norm(row.home_city || packedLine(row, "From home city")) === norm(fields.homeCity.value))
          );
          grid.innerHTML = matched.length ? matched.map((r) => card(r, false)).join("") : emptyCard("No approved profile matches these filters", "Try a wider salary range, another age group or another city. Our office may also have suitable staff who are not shown here yet.");
          if (count) count.textContent = matched.length + (matched.length === 1 ? " approved profile found" : " approved profiles found");
          const note = document.getElementById("public-staff-note");
          if (note) note.textContent = "Approved staff profiles are shown here with safe public details only. Green means Verified Staff. Yellow means approved and the Verified badge has not been added yet. Phone numbers and home addresses stay protected.";
        }
        Object.values(fields).forEach((el) => { if (el) el.addEventListener("change", render); });
        if (clear) clear.addEventListener("click", () => { Object.values(fields).forEach((el) => { if (el) el.value = ""; }); render(); });
        render();
      }
      if (categoryGrid && categoryBox) {
        const slug = categoryBox.getAttribute("data-staff-category");
        const name = categoryBox.getAttribute("data-staff-category-name") || "staff";
        const matched = rows.filter((row) => categoryMatches(row, slug));
        categoryGrid.innerHTML = matched.length ? matched.map((r) => card(r, false)).join("") : emptyCard("No approved " + name + " profile is shown yet", "Our office may have suitable " + name.toLowerCase() + " available after matching. Ask on WhatsApp or filter all approved staff profiles.");
        const note = document.getElementById("category-staff-note");
        if (note) note.textContent = matched.length ? matched.length + " approved " + name + (matched.length === 1 ? " profile is" : " profiles are") + " shown here with safe public details only. Green means Verified Staff. Yellow means approved and the Verified badge has not been added yet." : "No approved " + name + " profile is shown here yet. Availability is through our office subject to matching.";
      }
    })
    .catch(() => {
      const count = document.getElementById("staff-filter-count");
      if (count) count.textContent = "Profiles could not load. Please refresh or ask our office.";
      if (categoryGrid) categoryGrid.innerHTML = emptyCard("Profiles could not load", "Please refresh this page or ask our office on WhatsApp.");
    });
  });
})();

// Public client job display for the homepage slider and the New Jobs
// page. Reads only the safe public view, which returns active client
// requirements with role, city, area, duty, timings, salary and cleaned
// requirement details. Client name, phone and email are never requested
// here. If the view is not ready yet or no job is active, the example
// cards already on the page stay as they are.
(function publicJobDisplay() {
  const track = document.getElementById("home-jobs-track");
  const grid = document.getElementById("public-jobs-grid");
  const miniTrack = document.getElementById("start-jobs-track");
  if ((!track && !grid && !miniTrack) || !configured) return;
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function cleanDetails(text) {
    return String(text || "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter((line) => line && !/^(client name|area|timings|duty type|offered salary|preferred age|start date|mobile|phone|email)\s*:/i.test(line))
      .join(" ")
      .replace(/\b(client name|mobile|phone|email)\s*:\s*[^.\n]*/gi, "")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "")
      .replace(/\b\d{5}-\d{7}-\d\b/g, "")
      .replace(/\+?\d[\d\s-]{8,}\d/g, "")
      .replace(/\s{2,}/g, " ")
      .trim()
      .slice(0, 280);
  }
  function salaryText(row) {
    if (row.offered_salary) return shareSalaryLine("", row.offered_salary).trim();
    if (row.salary_min) return "Rs " + Number(row.salary_min).toLocaleString("en-PK");
    return "";
  }
  function packedJobLine(row, labelText) {
    const line = String(row.description || "").split("\n").find((l) => l.toLowerCase().startsWith(labelText.toLowerCase() + ":"));
    return line ? line.slice(labelText.length + 1).trim() : "";
  }
  function card(row, dup) {
    const role = row.role_needed || "Staff";
    const details = cleanDetails(row.description);
    const lines = [
      ["Role", role],
      ["City", row.city],
      ["Area", row.area],
      ["Duty type", row.duty_type || row.employment_type],
      ["Timings", row.timings],
      ["Offered salary", salaryText(row)],
      ["Preferred age", row.preferred_age_min ? row.preferred_age_min + (row.preferred_age_max ? " to " + row.preferred_age_max : " and above") + " years" : ""],
      ["Staff needed", row.staff_count],
      ["Start date", row.start_date ? String(row.start_date).slice(0, 10) : ""]
    ].filter(([, v]) => v != null && v !== "");
    const waText = encodeURIComponent("Assalamualaikum, I want to ask about the " + role + " job opening in " + (row.city || "Pakistan") + " on Easy Hiring Pakistan. Please share details through your office.");
    const shareUrl = "https://www.easyhiringpakistan.com/for-employers/#job-" + encodeURIComponent(row.id || "");
    const jobArea = row.area || packedJobLine(row, "Area");
    const shareText = [
      role + " job opening" + (row.city ? " in " + row.city : "") + (jobArea ? " (" + jobArea + ")" : ""),
      shareDutyLine(row.duty_type || row.employment_type || packedJobLine(row, "Duty type"), row.timings || packedJobLine(row, "Timings")),
      salaryText(row) ? "Offered salary " + salaryText(row) : "",
      cleanShareDetail(row.description),
      "Client name and contact details stay hidden. Enquiry happens through Easy Hiring Pakistan office.",
      "Follow Easy Hiring Pakistan on WhatsApp Channel for new jobs and staff updates " + WA_CHANNEL_URL
    ].filter(Boolean).join("\n");
    const share = shareButton(role + " job opening", shareText, shareUrl, dup);
    return '<article class="card job-card public-job-card' + (dup ? " dup" : "") + '"' + (dup ? ' aria-hidden="true"' : ' id="job-' + esc(row.id || "") + '"') + ">" +
      '<span class="badge">Open job</span>' +
      "<h3>" + esc(row.title || (role + " required")) + "</h3><p>" +
      lines.map(([k, v]) => "<strong>" + esc(k) + "</strong> " + esc(v)).join("<br>") +
      "</p>" + (details ? "<p>" + esc(details) + "</p>" : "") +
      "<p>Client name and contact details stay hidden. Ask our office about this job and we will guide the next step.</p>" +
      '<p class="card-actions"><a class="btn" href="https://wa.me/923358553964?text=' + waText + '"' + (dup ? ' tabindex="-1"' : "") + ">Ask About This Job on WhatsApp</a>" + share + "</p></article>";
  }

  // Start Here mini slide, real open jobs at normal speed, client
  // name and contact details never shown.
  function miniCard(row, dup) {
    const sub = [row.city, row.timings, salaryText(row)].filter(Boolean).join(", ");
    return '<div class="slide-card"' + (dup ? ' aria-hidden="true"' : "") + '><span class="mini-badge job">Open job</span><strong>' + esc(row.role_needed || "Staff required") + "</strong><span>" + esc(sub) + "</span></div>";
  }
  const norm = (v) => String(v || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  const aliases = {
    "nursing": ["nursing staff", "nurse", "nursing"],
    "patient-attendant": ["patient attendants", "patient attendant", "attendant"],
    "elder-care": ["elder care", "elderly care"],
    "maid": ["house maids", "house maid", "maid", "housemaid"],
    "babysitter": ["babysitter and nannies", "babysitter and nanny", "babysitter", "nanny", "nannies"],
    "cook": ["chef and cook", "chef", "cook", "house cook"],
    "batman": ["batman and helper", "batman", "helper"],
    "driver": ["driver"],
    "security-guards": ["security guards", "security guard", "watchman"],
    "office-staff": ["office staff", "receptionist", "data entry operator", "office boy", "sweeper", "graphic designer"],
    "couple-job": ["couple job", "couple", "husband and wife"],
    "online-quran-teachers": ["online quran teachers", "online quran teacher", "quran teacher"],
    "beauticians": ["beauticians", "beautician"]
  };
  function categoryMatches(row, slug) {
    if (!slug) return true;
    const role = norm(row.role_needed);
    return (aliases[slug] || []).some((x) => role === norm(x) || role.includes(norm(x)));
  }
  function salaryMatches(row, range) {
    if (!range) return true;
    const n = Number(row.salary_min) || Number(String(row.offered_salary || "").replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return false;
    const parts = range.split("-");
    const min = Number(parts[0] || 0);
    const max = parts[1] ? Number(parts[1]) : Infinity;
    return n >= min && n <= max;
  }
  function ageMatches(row, range) {
    if (!range) return true;
    // No age preference from the client means every age group matches.
    if (!row.preferred_age_min) return true;
    const parts = range.split("-");
    const min = Number(parts[0] || 0);
    const max = parts[1] ? Number(parts[1]) : Infinity;
    const jobMin = Number(row.preferred_age_min);
    const jobMax = row.preferred_age_max ? Number(row.preferred_age_max) : Infinity;
    return min <= jobMax && jobMin <= max;
  }
  function emptyCard(title, text) {
    return '<div class="card"><span class="badge approved">No matching job yet</span><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><p><a class="btn" href="https://wa.me/923358553964?text=' + encodeURIComponent("Assalamualaikum, I am looking for work through Easy Hiring Pakistan. Please guide me about open jobs.") + '">Ask Our Office on WhatsApp</a></p></div>';
  }
  function signUpPrompt(role) {
    const title = role === "client" ? "Staff sign in is needed for job filters" : "Sign up as staff to filter jobs";
    const text = role === "client"
      ? "You are signed in with a client account. New Jobs filters are for staff, so please sign in with a staff account to search open jobs by category, salary, age group and city."
      : "New Jobs filters are for signed in staff. Please sign up first as staff, then sign in with the same account to search open jobs by category, salary, age group and city.";
    return '<div class="card"><span class="badge approved">Staff account needed</span><h3>' + esc(title) + '</h3><p>' + esc(text) + '</p><p><a class="btn" href="../sign-up/?next=for-employers&role=staff">Sign Up</a> <a class="btn alt" href="../sign-in/?next=for-employers&role=staff">Sign In</a></p></div>';
  }
  async function staffAccess() {
    if (!grid) return { allowed: true, role: "" };
    try {
      const supabase = await getClient();
      const user = supabase ? await currentUser(supabase) : null;
      if (!user) return { allowed: false, role: "" };
      const meta = user.user_metadata || {};
      let profile = null;
      try {
        const { data } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
        profile = data;
      } catch (error) {}
      const role = (profile && profile.role) || meta.role || "";
      return { allowed: role === "staff" || role === "admin", role: role };
    } catch (error) {
      return { allowed: false, role: "" };
    }
  }
  const baseSelect = "id,title,role_needed,city,area,staff_count,offered_salary,salary_min,duty_type,employment_type,timings,start_date,description,status,created_at";
  function fetchJobs() {
    const headers = { apikey: config.anonKey, Authorization: "Bearer " + config.anonKey };
    const withAge = config.url + "/rest/v1/public_job_listings?select=" + baseSelect + ",preferred_age_min,preferred_age_max&order=created_at.desc&limit=100";
    const withoutAge = config.url + "/rest/v1/public_job_listings?select=" + baseSelect + "&order=created_at.desc&limit=100";
    return fetch(withAge, { headers: headers })
      .then((res) => (res.ok ? res.json() : fetch(withoutAge, { headers: headers }).then((r2) => (r2.ok ? r2.json() : []))))
      .catch(() => []);
  }
  staffAccess().then((access) => {
    if (grid && !access.allowed) {
      grid.innerHTML = signUpPrompt(access.role);
      document.querySelectorAll(".staff-filters select, .staff-filters button").forEach((el) => { el.disabled = true; });
      const count = document.getElementById("job-filter-count");
      if (count) count.textContent = "Sign up as staff to use filters";
      const note = document.getElementById("public-jobs-note");
      if (note) note.textContent = "Job filters are available to signed in staff only. Please sign up first, then sign in with the same staff account.";
      if (!track) return;
    }
    return fetchJobs().then((rows) => {
      rows = Array.isArray(rows) ? rows : [];
      if (miniTrack && rows.length) {
        const set = Array.from({ length: Math.max(1, Math.ceil(4 / rows.length)) }, () => rows).flat();
        miniTrack.innerHTML = set.map((r) => miniCard(r, false)).join("") + set.map((r) => miniCard(r, true)).join("");
        miniTrack.style.animationDuration = Math.max(12, set.length * 4) + "s";
      }
      if (miniTrack && rows.length) {
        const set = Array.from({ length: Math.max(1, Math.ceil(4 / rows.length)) }, () => rows).flat();
        miniTrack.innerHTML = set.map((r) => miniCard(r, false)).join("") + set.map((r) => miniCard(r, true)).join("");
        miniTrack.style.animationDuration = Math.max(21, set.length * 7) + "s";
      }
      if (track && rows.length) {
        track.innerHTML = rows.map((r) => card(r, false)).join("") + rows.map((r) => card(r, true)).join("");
        const note = document.getElementById("home-jobs-note");
        if (note) note.textContent = "Real client job openings are shown here with role, city, timings and salary. Client name and contact details stay hidden and enquiry happens through our office.";
      }
      if (grid && access.allowed) {
        const fields = {
          category: document.getElementById("job-filter-category"),
          salary: document.getElementById("job-filter-salary"),
          age: document.getElementById("job-filter-age"),
          city: document.getElementById("job-filter-city")
        };
        const count = document.getElementById("job-filter-count");
        const clear = document.getElementById("job-filter-clear");
        const params = new URLSearchParams(window.location.search);
        if (fields.category && params.get("category")) fields.category.value = params.get("category");
        if (fields.salary && params.get("salary")) fields.salary.value = params.get("salary");
        if (fields.age && params.get("age")) fields.age.value = params.get("age");
        if (fields.city && params.get("city")) fields.city.value = params.get("city");
        function render() {
          const matched = rows.filter((row) =>
            categoryMatches(row, fields.category && fields.category.value) &&
            salaryMatches(row, fields.salary && fields.salary.value) &&
            ageMatches(row, fields.age && fields.age.value) &&
            (!(fields.city && fields.city.value) || norm(row.city) === norm(fields.city.value))
          );
          grid.innerHTML = matched.length ? matched.map((r) => card(r, false)).join("") : emptyCard("No open job matches these filters", "Try a wider salary range, another age group or another city. Our office may also have suitable openings that are not shown here yet.");
          if (count) count.textContent = matched.length + (matched.length === 1 ? " open job found" : " open jobs found");
          const note = document.getElementById("public-jobs-note");
          if (note) note.textContent = "Real client job openings are shown below. Client name and contact details stay hidden, only the requirement is visible. Ask our office about any opening on WhatsApp.";
        }
        Object.values(fields).forEach((el) => { if (el) el.addEventListener("change", render); });
        if (clear) clear.addEventListener("click", () => { Object.values(fields).forEach((el) => { if (el) el.value = ""; }); render(); });
        render();
      }
    });
  }).catch(() => {
    const count = document.getElementById("job-filter-count");
    if (count && grid) count.textContent = "Jobs could not load. Please refresh or ask our office.";
  });
})();
