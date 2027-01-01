// دالة دخول الأعضاء والضامنين: تتحقق من الرمز ثم تعيد بيانات صاحب الرمز فقط.
// لا تقبل أي بيانات من المتصفح كحقيقة، وتبني التوقيع من السجل المحفوظ.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

async function sha(text: string): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
const normCode = (c: string) => String(c || "").trim().toUpperCase();

// تجزئة الرمز: PBKDF2-SHA256 مع ملح عشوائي لكل رمز. الصيغة: pbkdf2$<تكرار>$<ملح>$<تجزئة>
const PBKDF2_ITER = 100000;
const hexOf = (u: Uint8Array) => [...u].map((x) => x.toString(16).padStart(2, "0")).join("");
async function pbkdf2Hex(code: string, saltHex: string, iter: number): Promise<string> {
  const salt = Uint8Array.from(saltHex.match(/../g)!.map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iter }, key, 256);
  return hexOf(new Uint8Array(bits));
}
async function makeCodeHash(code: string): Promise<string> {
  const saltHex = hexOf(crypto.getRandomValues(new Uint8Array(16)));
  return `pbkdf2$${PBKDF2_ITER}$${saltHex}$${await pbkdf2Hex(code, saltHex, PBKDF2_ITER)}`;
}
// يتحقق من الرمز. الرموز القديمة (SHA-256 بلا ملح) تُقبل مرة وتُرقّى عند الدخول الناجح
async function verifyCode(code: string, stored: string): Promise<{ ok: boolean; legacy: boolean }> {
  if (stored.startsWith("pbkdf2$")) {
    const [, iter, saltHex, hash] = stored.split("$");
    return { ok: (await pbkdf2Hex(code, saltHex, Number(iter))) === hash, legacy: false };
  }
  return { ok: (await sha(code)) === stored, legacy: true };
}
function decodeB64(s: string): Uint8Array | null {
  try { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); } catch { return null; }
}

// نص التعهد الثابت (نسخة معتمدة). تغيير النص يتطلب نسخة جديدة من الإصدار.
const PLEDGE_VERSION = "v1";
const pledgeText = (name: string, idNo: string) =>
  "إقرار وتعهد إلكتروني بالانضمام والالتزام بضوابط الجمعية\n" +
  "أقر أنا: " + name + "، الرقم المدني: " + (idNo || "(غير مسجل)") + "، وبكامل أهليتي، بموافقتي التامة على الانضمام إلى الجمعية، وأتعهد بالآتي:\n" +
  "1. الالتزام بالسداد المنتظم في موعد استحقاق كل شهر، وفق كشف الحساب المعروض في البوابة.\n" +
  "2. الاستمرارية وعدم الانسحاب بعد بدء الجمعية إلا بموافقة إدارة الجمعية وتوفير بديل موثوق.\n" +
  "3. في حال استلامي لدوري في الجمعية، ألتزم بالاستمرار في سداد الأقساط المتبقية عليّ في مواعيدها حتى نهاية الجمعية.\n" +
  "4. أتحمل مسؤولية صحة البيانات المسجلة باسمي، وألتزم بتحديث رقم الهاتف والحساب البنكي عند تغييرهما.\n" +
  "5. أقر باطلاعي على نظام عمل الجمعية وشروطها.";

async function accountView(acc: any) {
  const { data: snap } = await sb.from("access_snapshots").select("data,updated_at").eq("access_id", acc.id).maybeSingle();
  let will: any = null;
  let signed: any[] = [];
  if (acc.role === "member") {
    const { data: d } = await sb.from("member_wills").select("id,content,content_hash,status,created_at")
      .eq("member_id", acc.member_id).eq("status", "draft").order("created_at", { ascending: false }).limit(1).maybeSingle();
    will = d ? { id: d.id, content: d.content, content_hash: d.content_hash } : null;
    const { data: s } = await sb.from("member_wills").select("id,signed_at,member_signed_at,status")
      .eq("member_id", acc.member_id).eq("status", "signed").order("signed_at", { ascending: false });
    signed = s || [];
  }
  let pledge: any = null;
  let intake: any = null;
  if (acc.role === "member") {
    const { data: it } = await sb.from("member_intake").select("full_name,id_number,phone,birth_date,address,id_expiry,owner_entered,member_confirmed_at").eq("member_id", acc.member_id).maybeSingle();
    intake = it ?? null;
    const { data: mem } = await sb.from("members").select("name").eq("id", acc.member_id).maybeSingle();
    const { data: pl } = await sb.from("member_pledges").select("accepted_at").eq("member_id", acc.member_id).eq("version", PLEDGE_VERSION).maybeSingle();
    pledge = { version: PLEDGE_VERSION, text: pledgeText(intake?.full_name || mem?.name || "", intake?.id_number || ""), accepted_at: pl?.accepted_at ?? null };
  }
  // بيانات أدخلها المسؤول تحتاج تأكيد العضو وإكمال الناقص قبل اعتبار التسجيل منجزا
  const intakePending = !!intake && !!intake.owner_entered && !intake.member_confirmed_at;
  const onboarding = { intake_done: !!intake && !intakePending, intake_pending: intakePending, pledge_done: !!pledge?.accepted_at, will_done: signed.length > 0 };
  let notices: any[] = [];
  if (acc.role === "member") {
    const { data: nt } = await sb.from("member_notices").select("id,message,created_at").eq("member_id", acc.member_id).is("read_at", null).order("created_at");
    notices = nt || [];
  }
  let payouts: any[] = [];
  if (acc.role === "member") {
    const { data: po } = await sb.from("member_payouts")
      .select("id,amount,paid_at,paid_by,method,bank_ref,recipient_confirmed_at")
      .eq("member_id", acc.member_id).order("paid_at", { ascending: true });
    payouts = po || [];
  }
  return { ok: true, role: acc.role, snapshot: snap?.data ?? null, snapshot_at: snap?.updated_at ?? null, will, signed, pledge, intake, onboarding, notices, payouts };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "bad_json" }, 400); }
  const { action, access_id, code } = body || {};
  if (typeof access_id !== "string" || typeof code !== "string") return json({ error: "bad_request" }, 400);

  const { data: acc } = await sb.from("access_accounts").select("*").eq("id", access_id).maybeSingle();
  if (!acc) return json({ error: "no_access" }, 404);
  // البوابة للأعضاء فقط. الضامن ليس له حساب ولا يدخل البوابة.
  if (acc.role !== "member") return json({ error: "no_access" }, 404);
  // قفل مؤقت بعد 5 محاولات خاطئة متتالية لمدة 15 دقيقة
  const { data: fail } = await sb.from("access_login_failures").select("fails,locked_until").eq("access_id", acc.id).maybeSingle();
  if (fail?.locked_until && new Date(fail.locked_until).getTime() > Date.now()) return json({ error: "locked" }, 429);
  const verdict = await verifyCode(normCode(code), acc.code_hash);
  if (!verdict.ok) {
    const n = (fail?.fails ?? 0) + 1;
    const lock = n >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    await sb.from("access_login_failures").upsert({ access_id: acc.id, fails: lock ? 0 : n, locked_until: lock });
    return json({ error: "bad_code" }, 401);
  }
  if (fail) await sb.from("access_login_failures").delete().eq("access_id", acc.id);
  if (verdict.legacy) await sb.from("access_accounts").update({ code_hash: await makeCodeHash(normCode(code)) }).eq("id", acc.id);

  // أول دخول بالرمز المؤقت: لا يُعرض شيء قبل تغيير الرمز
  if (action === "set_code") {
    const nc = normCode(body.new_code);
    if (nc.length < 6 || nc === normCode(code)) return json({ error: "weak_code" }, 400);
    await sb.from("access_accounts").update({ code_hash: await makeCodeHash(nc), must_change: false, last_login_at: new Date().toISOString() }).eq("id", acc.id);
    return json(await accountView({ ...acc, must_change: false }));
  }
  if (acc.must_change) return json({ must_change: true }, action === "login" ? 200 : 403);

  if (action === "confirm_payout") {
    if (acc.role !== "member") return json({ error: "forbidden" }, 403);
    const pid = body.payout_id;
    if (typeof pid !== "string") return json({ error: "bad_request" }, 400);
    await sb.from("member_payouts").update({ recipient_confirmed_at: new Date().toISOString() })
      .eq("id", pid).eq("member_id", acc.member_id).is("recipient_confirmed_at", null);
    return json(await accountView(acc));
  }
  if (action === "ack_notices") {
    await sb.from("member_notices").update({ read_at: new Date().toISOString() }).eq("member_id", acc.member_id).is("read_at", null);
    return json(await accountView(acc));
  }
  if (action === "login" || action === "data") {
    if (action === "login") await sb.from("access_accounts").update({ last_login_at: new Date().toISOString() }).eq("id", acc.id);
    return json(await accountView(acc));
  }

  if (action === "save_intake") {
    if (acc.role !== "member") return json({ error: "forbidden" }, 403);
    const full_name = String(body.full_name || "").trim();
    const id_number = String(body.id_number || "").trim();
    const phone = String(body.phone || "").trim();
    const birth_date = String(body.birth_date || "").trim();
    const address = String(body.address || "").trim();
    if (full_name.length < 3) return json({ error: "bad_name" }, 400);
    if (!/^[0-9]{5,20}$/.test(id_number)) return json({ error: "bad_id" }, 400);
    if (!/^[0-9]{7,15}$/.test(phone)) return json({ error: "bad_phone" }, 400);
    if (birth_date && !/^\d{4}-\d{2}-\d{2}$/.test(birth_date)) return json({ error: "bad_birth" }, 400);
    if (address.length > 200) return json({ error: "bad_address" }, 400);
    // صورة البطاقة بعد اقتطاعها في المتصفح: JPEG فقط، بحد أقصى 1.5 ميغابايت
    let cardPath: string | null = null;
    const cardB64 = String(body.card_image_base64 || "").replace(/^data:image\/jpeg;base64,/, "");
    if (cardB64) {
      const cardBytes = decodeB64(cardB64);
      if (!cardBytes || cardBytes.length > 1.5 * 1024 * 1024) return json({ error: "bad_card_image" }, 400);
      cardPath = `${acc.association_id}/${acc.member_id}/id-card-${Date.now()}.jpg`;
      const up = await sb.storage.from("member-docs").upload(cardPath, cardBytes, { contentType: "image/jpeg" });
      if (up.error) return json({ error: "upload_failed" }, 500);
    }
    // الصورة الشخصية والتوقيع: مطلوبان عند أول تسجيل، ويمكن تغييرهما لاحقا
    const { data: prev } = await sb.from("member_intake").select("id_card_path,selfie_path,signature_path").eq("member_id", acc.member_id).maybeSingle();
    if (!cardPath && !prev?.id_card_path) return json({ error: "card_required" }, 400);
    let selfiePath: string | null = null;
    const selfieB64 = String(body.selfie_image_base64 || "").replace(/^data:image\/jpeg;base64,/, "");
    if (selfieB64) {
      const selfieBytes = decodeB64(selfieB64);
      if (!selfieBytes || selfieBytes.length > 1.5 * 1024 * 1024) return json({ error: "bad_selfie" }, 400);
      selfiePath = `${acc.association_id}/${acc.member_id}/selfie-${Date.now()}.jpg`;
      const up = await sb.storage.from("member-docs").upload(selfiePath, selfieBytes, { contentType: "image/jpeg" });
      if (up.error) return json({ error: "upload_failed" }, 500);
    } else if (!prev?.selfie_path) return json({ error: "selfie_required" }, 400);
    let signPath: string | null = null;
    const signB64 = String(body.signature_png || "").replace(/^data:image\/png;base64,/, "");
    if (signB64) {
      const signBytes = decodeB64(signB64);
      if (!signBytes || signBytes.length > 500 * 1024) return json({ error: "bad_signature" }, 400);
      signPath = `${acc.association_id}/${acc.member_id}/intake-sign-${Date.now()}.png`;
      const up = await sb.storage.from("member-docs").upload(signPath, signBytes, { contentType: "image/png" });
      if (up.error) return json({ error: "upload_failed" }, 500);
    } else if (!prev?.signature_path) return json({ error: "signature_required" }, 400);
    const expiry = String(body.id_expiry || "").trim();
    if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return json({ error: "bad_expiry" }, 400);
    const row: any = {
      member_id: acc.member_id, association_id: acc.association_id, full_name, id_number, phone,
      birth_date: birth_date || null, address: address || null, id_expiry: expiry || null,
      updated_at: new Date().toISOString(), member_confirmed_at: new Date().toISOString(),
    };
    if (cardPath) row.id_card_path = cardPath;
    if (selfiePath) row.selfie_path = selfiePath;
    if (signPath) row.signature_path = signPath;
    const { error } = await sb.from("member_intake").upsert(row, { onConflict: "member_id" });
    if (error) return json({ error: "save_failed" }, 500);
    return json(await accountView(acc));
  }

  if (action === "accept_pledge") {
    if (acc.role !== "member") return json({ error: "forbidden" }, 403);
    if (body.agree !== true) return json({ error: "need_agree" }, 400);
    const { data: it } = await sb.from("member_intake").select("member_id").eq("member_id", acc.member_id).maybeSingle();
    if (!it) return json({ error: "intake_required" }, 403);
    await sb.from("member_pledges").upsert(
      { association_id: acc.association_id, member_id: acc.member_id, version: PLEDGE_VERSION,
        accepted_at: new Date().toISOString(), user_agent: String(body.user_agent || "").slice(0, 300) },
      { onConflict: "member_id,version", ignoreDuplicates: true });
    return json(await accountView(acc));
  }

  if (action === "sign_will") {
    if (acc.role !== "member") return json({ error: "forbidden" }, 403);
    if (body.agree !== true) return json({ error: "need_agree" }, 400);
    const { data: pl } = await sb.from("member_pledges").select("member_id").eq("member_id", acc.member_id).eq("version", PLEDGE_VERSION).maybeSingle();
    if (!pl) return json({ error: "pledge_required" }, 403);
    const png = String(body.signature_png || "").replace(/^data:image\/png;base64,/, "");
    if (png.length < 100) return json({ error: "no_signature" }, 400);
    const { data: draft } = await sb.from("member_wills").select("id,content,content_hash")
      .eq("member_id", acc.member_id).eq("status", "draft").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (!draft) return json({ error: "no_draft" }, 404);
    if ((await sha(draft.content)) !== draft.content_hash) return json({ error: "hash_mismatch" }, 409);
    const bytes = decodeB64(png);
    if (!bytes) return json({ error: "bad_signature" }, 400);
    const path = `${acc.association_id}/${acc.member_id}/member-sign-${Date.now()}.png`;
    const up = await sb.storage.from("member-docs").upload(path, bytes, { contentType: "image/png" });
    if (up.error) return json({ error: "upload_failed" }, 500);
    const { error } = await sb.from("member_wills").update({
      status: "signed",
      member_signature_path: path,
      member_signed_at: new Date().toISOString(),
      member_user_agent: String(body.user_agent || "").slice(0, 300),
    }).eq("id", draft.id);
    if (error) return json({ error: "save_failed" }, 500);
    return json(await accountView({ ...acc }));
  }

  if (action === "upload_receipt") {
    if (acc.role !== "member") return json({ error: "forbidden" }, 403);
    const { data: onb } = await sb.from("member_pledges").select("member_id").eq("member_id", acc.member_id).eq("version", PLEDGE_VERSION).maybeSingle();
    const { data: onbIntake } = await sb.from("member_intake").select("member_id").eq("member_id", acc.member_id).maybeSingle();
    const { data: onbWill } = await sb.from("member_wills").select("id").eq("member_id", acc.member_id).eq("status", "signed").limit(1).maybeSingle();
    if (!onb || !onbIntake || !onbWill) return json({ error: "onboarding_incomplete" }, 403);
    const month = Number(body.month_index);
    const amount = Number(body.amount);
    const { data: assoc } = await sb.from("associations").select("months").eq("id", acc.association_id).maybeSingle();
    if (!Number.isInteger(month) || !assoc || month < 1 || month > assoc.months) return json({ error: "bad_month" }, 400);
    if (!(amount > 0) || amount > 1000000) return json({ error: "bad_amount" }, 400);
    const ext: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf" };
    const type = String(body.file_type || "");
    if (!ext[type]) return json({ error: "bad_file_type" }, 400);
    const b64 = String(body.file_base64 || "").replace(/^data:[^;]+;base64,/, "");
    if (b64.length < 100) return json({ error: "no_file" }, 400);
    const bytes = decodeB64(b64);
    if (!bytes) return json({ error: "bad_file" }, 400);
    if (bytes.length > 4 * 1024 * 1024) return json({ error: "file_too_big" }, 413);
    // حد يومي: 3 إيصالات لكل عضو في آخر 24 ساعة
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count: recent } = await sb.from("payments").select("id", { count: "exact", head: true })
      .eq("member_id", acc.member_id).eq("kind", "subscription").gte("submitted_at", since);
    if ((recent ?? 0) >= 3) return json({ error: "daily_limit" }, 429);
    const path = `${acc.association_id}/${acc.member_id}/${Date.now()}.${ext[type]}`;
    const up = await sb.storage.from("receipts").upload(path, bytes, { contentType: type });
    if (up.error) return json({ error: "upload_failed" }, 500);
    const { error } = await sb.from("payments").insert({
      association_id: acc.association_id, member_id: acc.member_id, month_index: month,
      kind: "subscription", status: "pending", amount, receipt_path: path,
      submitted_at: new Date().toISOString(),
    });
    if (error) return json({ error: "save_failed" }, 500);
    return json({ ok: true });
  }

  return json({ error: "bad_action" }, 400);
});
