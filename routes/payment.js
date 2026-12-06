// routes/payment.js
const express = require('express');
const router = express.Router();
const paymentService = require('../services/payment.service');
const logger = require('../classes/custom-logger');

/**
 * @route   POST /payment/callback
 * @desc    Where SEP sends the buyer's browser back after paying, as a form post
 *          (State, RefNum, ResNum, TraceNo, ...). Redirects to the buyer's orders or basket.
 * @access  Public: the buyer's login cookie isn't sent on this cross-site post
 */
router.post('/callback', express.urlencoded({ extended: false }), async (req, res) => {
  let url;
  try {
    url = await paymentService.handleCallback(req.body);
  } catch (error) {
    logger.error(`[payment] callback failed: ${error.stack || error.message} body: ${JSON.stringify(req.body)}`);
    url = paymentService.failureUrl('not-verified');
  }
  // 303 so the browser follows with a GET
  res.redirect(303, url);
});

module.exports = router;
