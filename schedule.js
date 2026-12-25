// محرك حساب الاستلامات: يحسب استحقاق كل عضو، ويقسم الهرمي إلى نصفين متساويين،
// ويعدل النصف الآخر تلقائيا عند تعديل أحدهما، ويعدل الدفعات الأخيرة في نظام الدفعات.

// الاستحقاق = الاشتراك × عدد أشهر الجمعية
function entitlement(subscription, months) {
  return subscription * months;
}

// نظام هرمي: نصفان متساويان
function splitPyramid(total) {
  const half = total / 2;
  if (!Number.isInteger(half)) throw new Error('المبلغ لا يقبل القسمة على نصفين صحيحين');
  return [half, half];
}

// تعديل نصف في النظام الهرمي: يُعدَّل الآخر بالفرق حتى يبقى المجموع ثابتا
function adjustPyramid(entitled, halves, index, newAmount) {
  if (newAmount < 0 || newAmount > entitled) throw new Error('المبلغ خارج الحدود');
  const other = 1 - index;
  const result = [...halves];
  result[index] = newAmount;
  result[other] = entitled - newAmount;
  return result;
}

// تعديل دفعة في نظام الدفعات: الفرق يُوزَّع على الدفعات الأخيرة تلقائيا
function adjustBatches(entitled, batches, index, newAmount) {
  if (newAmount < 0) throw new Error('المبلغ لا يمكن أن يكون سالبا');
  const result = batches.map(b => b.amount);
  let diff = newAmount - result[index];
  result[index] = newAmount;
  for (let i = result.length - 1; i >= 0 && diff !== 0; i--) {
    if (i === index) continue;
    const canTake = diff > 0 ? Math.min(diff, result[i]) : diff; // عند النقص نضيف للدفعات الأخيرة
    result[i] -= canTake;
    diff -= canTake;
  }
  if (diff !== 0) throw new Error('لا يمكن توزيع الفرق على باقي الدفعات');
  const total = result.reduce((s, v) => s + v, 0);
  if (total !== entitled) throw new Error('مجموع الدفعات لا يساوي الاستحقاق');
  return batches.map((b, i) => ({ ...b, amount: result[i] }));
}

// فحص القدرة: مجموع الاستلامات في كل شهر لا يتجاوز مجموع اشتراكات ذلك الشهر
function checkCapacity(receipts, capacityByMonth) {
  const totals = {};
  for (const r of receipts) totals[r.month] = (totals[r.month] || 0) + r.amount;
  const problems = [];
  for (const [month, total] of Object.entries(totals)) {
    const cap = capacityByMonth[month] ?? 0;
    if (total > cap) problems.push({ month: Number(month), receipts: total, capacity: cap, excess: total - cap });
  }
  return { ok: problems.length === 0, totals, problems };
}


// نظام الدفعات: يحدد المدير عدد الدفعات وشهر كل دفعة، والمبلغ يُقسَّم بالتساوي تلقائيا
// والباقي (إن وُجد) يُضاف إلى الدفعة الأخيرة
function makeBatches(entitled, months) {
  const n = months.length;
  if (n === 0) throw new Error('يجب تحديد دفعة واحدة على الأقل');
  const base = Math.floor(entitled / n);
  const rest = entitled - base * n;
  return months.map((month, i) => ({ month, amount: base + (i === n - 1 ? rest : 0) }));
}

if (typeof module !== 'undefined') module.exports = { entitlement, splitPyramid, adjustPyramid, adjustBatches, makeBatches, checkCapacity };
