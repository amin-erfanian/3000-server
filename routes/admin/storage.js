const express = require('express');
const router = express.Router();

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');
const uploadRoutes = require('../storage-upload');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

// Shared upload handler (POST /upload) behind admin auth
router.use(uploadRoutes);

module.exports = router;
