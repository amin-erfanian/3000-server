// routes/buyer/cart.js
// Every route answers with the whole basket (see CartService.getCart) so the client can just replace its copy.
const express = require('express');
const router = express.Router();
const cartService = require('../../services/cart.service');
const paymentService = require('../../services/payment.service');
const authMiddleware = require('../../middlewares/authorization');
const role = require('../../middlewares/role');

router.use(authMiddleware);
router.use(role(['user']));

/**
 * @route   GET /cart
 * @desc    The user's basket with prices and lock expiry
 * @access  User
 */
router.get('/', async (req, res) => {
  res.json(await cartService.getCart(req.user._id));
});

/**
 * @route   POST /cart/items
 * @desc    Add units of a variant to the basket and lock them. body: { variantId, quantity = 1 }
 * @access  User
 */
router.post('/items', async (req, res) => {
  const { variantId, quantity = 1 } = req.body;
  res.json(await cartService.addItem(req.user._id, variantId, quantity));
});

/**
 * @route   PUT /cart/items/:variantId
 * @desc    Set the quantity of a basket item and renew its lock. body: { quantity }
 * @access  User
 */
router.put('/items/:variantId', async (req, res) => {
  res.json(await cartService.setItemQuantity(req.user._id, req.params.variantId, req.body.quantity));
});

/**
 * @route   DELETE /cart/items/:variantId
 * @desc    Remove an item from the basket and release its lock
 * @access  User
 */
router.delete('/items/:variantId', async (req, res) => {
  res.json(await cartService.removeItem(req.user._id, req.params.variantId));
});

/**
 * @route   POST /cart/renew
 * @desc    Re-lock every basket item for another lock period
 * @access  User
 */
router.post('/renew', async (req, res) => {
  res.json(await cartService.renewCart(req.user._id));
});

/**
 * @route   POST /cart/checkout
 * @desc    Start paying for the basket. Answers { url, token }: the browser posts `Token` to `url`
 *          to open the Saman gateway. The orders are created when the payment is confirmed (/payment/callback).
 * @access  User
 */
router.post('/checkout', async (req, res) => {
  res.status(201).json(await paymentService.start(req.user._id));
});

/**
 * @route   DELETE /cart
 * @desc    Empty the basket and release all locks
 * @access  User
 */
router.delete('/', async (req, res) => {
  res.json(await cartService.clearCart(req.user._id));
});

module.exports = router;
