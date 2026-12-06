import { get, put } from "@vercel/blob";

const CLIENT_ID = "164141962348-ncp32kh8hlp5vns14k0ir8uu5bp18j2i.apps.googleusercontent.com";
const ALLOWED_ORIGINS = new Set([
  "https://meu-dindin.pages.dev",
  "https://meu-dindin-lake.vercel.app",
  "https://meu-dindin.vercel.app"
]);

function send(res, status, body, origin) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }
  res.end(JSON.stringify(body));
}

async function verifyGoogleToken(req) {
  const auth = req.headers.authorization || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (!match) throw Object.assign(new Error("Faça login com sua conta Google."), { statusCode: 401 });
  const response = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(match[1]));
  if (!response.ok) throw Object.assign(new Error("Sessão Google inválida. Entre novamente."), { statusCode: 401 });
  const claims = await response.json();
  // Qualquer conta Google com token válido pode usar: a separação continua por
  // `sub` no caminho do Blob (meu-dindin/users/<sub>.json), um arquivo por conta.
  if (claims.aud !== CLIENT_ID || claims.email_verified !== "true" ||
      !claims.sub || Number(claims.exp) * 1000 <= Date.now()) {
    throw Object.assign(new Error("Sessão Google inválida. Entre novamente."), { statusCode: 401 });
  }
  return claims.sub;
}

export default async function handler(req, res) {
  const origin = req.headers.origin || "";
  if (req.method === "OPTIONS") return send(res, 204, {}, origin);
  if (origin && !ALLOWED_ORIGINS.has(origin)) return send(res, 403, { error: "Origem não autorizada." }, origin);
  if (!["GET", "POST"].includes(req.method)) return send(res, 405, { error: "Método não permitido." }, origin);

  try {
    const subject = await verifyGoogleToken(req);
    const pathname = "meu-dindin/users/" + subject + ".json";


    if (req.method === "GET") {
      const file = await get(pathname, { access: "private", useCache: false });
      if (!file || file.statusCode !== 200) return send(res, 200, { exists: false, transactions: [] }, origin);
      const raw = await new Response(file.stream).text();
      const saved = JSON.parse(raw);
      return send(res, 200, { exists: true, transactions: Array.isArray(saved.transactions) ? saved.transactions : [], financeData: saved.financeData && typeof saved.financeData === "object" ? saved.financeData : null, updatedAt: saved.updatedAt || null }, origin);
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.action !== "save" || !Array.isArray(body.transactions)) {
      return send(res, 400, { error: "Dados inválidos." }, origin);
    }
    if (body.transactions.length > 10000) return send(res, 413, { error: "Limite de lançamentos excedido." }, origin);
    let previous = null;
    try {
      const existing = await get(pathname, { access: "private", useCache: false });
      if (existing && existing.statusCode === 200) previous = JSON.parse(await new Response(existing.stream).text());
    } catch (_) {}
    const hasFinanceData = body.financeData && typeof body.financeData === "object";
    const financeData = hasFinanceData ? body.financeData : (previous && previous.financeData) || null;
    const legacyTransactions = hasFinanceData
      ? (previous && Array.isArray(previous.transactions) ? previous.transactions : (Array.isArray(body.financeData.legacyTransactions) ? body.financeData.legacyTransactions : []))
      : body.transactions;
    const payload = JSON.stringify({ transactions: legacyTransactions, financeData, updatedAt: new Date().toISOString() });
    await put(pathname, payload, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 0
    });
    return send(res, 200, { ok: true, updatedAt: new Date().toISOString() }, origin);
  } catch (error) {
    const status = Number(error && error.statusCode) || 500;
    if (status >= 500) console.error("[meu-dindin sync]", error);
    return send(
      res,
      status,
      { error: status >= 500 ? "Falha temporária ao acessar os dados. Tente novamente." : (error.message || "Não foi possível sincronizar.") },
      origin
    );
  }
}
