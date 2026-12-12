const express = require('express');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');
const uploadRoutes = require('../storage-upload');

const router = express.Router();

// Only logged-in sellers may upload
router.use(authMiddleware);
router.use(roleMiddleware(['seller']));

router.use(uploadRoutes);

module.exports = router;
