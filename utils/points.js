function parsePoints(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const minorUnits = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(minorUnits) || minorUnits <= 0) return null;
  return minorUnits;
}

function formatPoints(minorUnits) {
  if (!Number.isSafeInteger(minorUnits) || minorUnits < 0) return '0';
  const whole = Math.floor(minorUnits / 100);
  const fraction = String(minorUnits % 100).padStart(2, '0');
  return fraction === '00' ? String(whole) : `${whole}.${fraction.replace(/0$/, '')}`;
}

function calculateWithdrawalFee(amountMinor,feeBps=1500) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return 0;
  if(!Number.isInteger(feeBps) || feeBps<0 || feeBps>5000)throw new Error('提现手续费配置无效');
  return Math.floor(amountMinor/10000)*feeBps+Math.floor(((amountMinor%10000)*feeBps+5000)/10000);
}

module.exports = { parsePoints, formatPoints, calculateWithdrawalFee };
