// Saman Electronic Payment (SEP) online gateway, standard OnlinePG
// Docs: "Payment Documents/IPG_Doc/مستند فنی نسخه 3.6.pdf" at the workspace root
// Env: SEP_TERMINAL_ID (merchant terminal), PAYMENT_CALLBACK_URL (where SEP posts the result back)
// Token requests are only accepted from the server IPs registered with SEP.
const axios = require('axios');
const CustomError = require('../classes/custom-error');

const GATEWAY_URL = 'https://sep.shaparak.ir/OnlinePG/OnlinePG';
const VERIFY_URL = 'https://sep.shaparak.ir/verifyTxnRandomSessionkey/ipg/VerifyTransaction';
const REVERSE_URL = 'https://sep.shaparak.ir/verifyTxnRandomSessionkey/ipg/ReverseTransaction';

const TERMINAL_ID = process.env.SEP_TERMINAL_ID || '21701605';
const CALLBACK_URL = process.env.PAYMENT_CALLBACK_URL || 'https://store3000.ir/api/payment/callback';

const TIMEOUT = 15_000;

const gatewayFailed = (details) =>
  new CustomError(
    502,
    'PAYMENT_GATEWAY_FAILED',
    {
      fa: 'اتصال به درگاه پرداخت با خطا مواجه شد. لطفا دوباره تلاش کنید.',
      en: 'Could not connect to the payment gateway. Please try again.',
    },
    `sep ${details}`,
  );

// 09xxxxxxxxx -> 9xxxxxxxxx, as in SEP's examples
const toCellNumber = (phone) => String(phone || '').replace(/^(\+98|0098|98|0)/, '');

/**
 * Get a payment token. The buyer's browser then posts it to GATEWAY_URL.
 * @param amount  integer, in rials
 * @param resNum  our unique id for this payment; SEP posts it back to the callback
 * @returns {Promise<{ url: string, token: string }>}
 */
const requestToken = async ({ amount, resNum, phone }) => {
  let data;
  try {
    ({ data } = await axios.post(
      GATEWAY_URL,
      {
        action: 'token',
        TerminalId: TERMINAL_ID,
        Amount: amount,
        ResNum: resNum,
        RedirectUrl: CALLBACK_URL,
        CellNumber: toCellNumber(phone),
      },
      { timeout: TIMEOUT },
    ));
  } catch (error) {
    throw gatewayFailed(`token ${error.response?.status ?? error.code}: ${JSON.stringify(error.response?.data ?? error.message)}`);
  }

  // { status: 1, token } or { status: -1, errorCode, errorDesc }
  if (data?.status !== 1 || !data.token) throw gatewayFailed(`token rejected: ${JSON.stringify(data)}`);

  return { url: GATEWAY_URL, token: data.token };
};

/**
 * Confirm a payment SEP reported as OK. Until this succeeds the money isn't ours:
 * SEP refunds unverified payments automatically.
 * Network errors are thrown; a rejection is returned (check `Success` / `ResultCode`).
 * @returns {Promise<{ Success: boolean, ResultCode: number, ResultDescription: string, TransactionDetail?: object }>}
 */
const verifyTransaction = async (refNum) => {
  const { data } = await axios.post(
    VERIFY_URL,
    { RefNum: refNum, TerminalNumber: Number(TERMINAL_ID) },
    { timeout: TIMEOUT },
  );
  return data;
};

// Refund a verified payment (e.g. the stock ran out before the order could be placed)
const reverseTransaction = async (refNum) => {
  const { data } = await axios.post(
    REVERSE_URL,
    { RefNum: refNum, TerminalNumber: Number(TERMINAL_ID) },
    { timeout: TIMEOUT },
  );
  return data;
};

// Result `State` values SEP posts to the callback; anything but OK means nothing was paid
const STATES = {
  OK: 'OK',
  CANCELED_BY_USER: 'CanceledByUser',
};

module.exports = { TERMINAL_ID, STATES, requestToken, verifyTransaction, reverseTransaction };
