// Deliberately non-routable test data. No live account, subscriber or merchant is used.
const dialCode = '0';
const localPhone = '000' + '0'.repeat(4) + '0042';
module.exports = Object.freeze({
  sampleId: n => ['00000000','0000','4000','8000',String(n).padStart(12,'0')].join('-'),
  dialCode, localPhone,
  fullPhone: '+' + dialCode + localPhone,
  maskedPhone: '+0 000****0042',
  appId: 'wx' + '0'.repeat(16),
  otherApp: 'wx' + '1'.repeat(16),
  merchant: '0'.repeat(10),
  otherMerchant: '0'.repeat(9) + '1'
});
