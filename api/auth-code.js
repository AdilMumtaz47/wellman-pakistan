// Same domain fallback for email codes. Some phone browsers, WhatsApp
// in app browsers and mobile networks block or drop direct requests to
// the Supabase domain, which showed users a browser error again and
// again. The page still tries Supabase directly first. Only when that
// network request fails does it call this address on our own domain,
// and this function forwards the same request server to server.
// The key below is the public publishable browser key, not a secret.
const SUPABASE_URL = "https://zynkinynudebmebtyfxc.supabase.co";
const PUBLISHABLE_KEY = "sb_publishable_rplhQ6axFRKQuOM1iLU-eQ_HNxUb-78";

async function forward(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  let response;
  try {
  response = await fetch(SUPABASE_URL + path, {
    method: "POST",
    signal: controller.signal,
    headers: {
      "apikey": PUBLISHABLE_KEY,
      "Authorization": "Bearer " + PUBLISHABLE_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });
  } finally { clearTimeout(timer); }
  let data = {};
  try { data = await response.json(); } catch (error) {}
  return { status: response.status, data };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.status(405).json({ message: "Method not allowed" });
    return;
  }
  const origin = String(req.headers.origin || "");
  if (origin && !/^https:\/\/(www\.)?easyhiringpakistan\.com$/.test(origin)) {
    res.status(403).json({ message: "Forbidden" });
    return;
  }
  let body = req.body || {};
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (error) { body = {}; }
  }
  const email = String(body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ message: "Please write a correct email address." });
    return;
  }
  try {
    if (body.action === "send") {
      const result = await forward(
        "/auth/v1/otp?redirect_to=" + encodeURIComponent("https://www.easyhiringpakistan.com/sign-in/"),
        { email, create_user: Boolean(body.create_user), data: body.data || {} }
      );
      res.status(result.status).json(result.data);
      return;
    }
    if (body.action === "verify") {
      const token = String(body.token || "").replace(/\D/g, "");
      if (token.length !== 6) {
        res.status(400).json({ message: "Please write the six digit code." });
        return;
      }
      const types = body.create_user ? ["email", "signup"] : ["email"];
      let last = null;
      for (const type of types) {
        last = await forward("/auth/v1/verify", { email, token, type });
        if (last.status < 300 && last.data && last.data.access_token) break;
        if (!/expired|invalid|token|otp/i.test(JSON.stringify(last.data || {}))) break;
      }
      res.status(last.status).json(last.data);
      return;
    }
    res.status(400).json({ message: "Unknown action" });
  } catch (error) {
    res.status(502).json({ message: "Code service is busy. Please tap again in a moment." });
  }
};
