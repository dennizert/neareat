const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/auth');
const { requireRestaurant } = require('../middleware/roles');
const aiRateLimit = require('../middleware/aiRateLimit');
const {
  registerRestaurant, getMyProfile, updateHours,
  uploadMenuItem, getMenuItemData, deleteMenuItem,
  replyToReview, deleteReply,
  updateDiscount, activateInstantDiscount, deactivateInstantDiscount,
  updateAnnouncement, updateInfo, getStats, getMyReviews,
  sendCampaign, getAnalytics, getWeeklyReport, getOccupancy,
  createPhotoUploadUrl, addPhoto, listPhotos, deletePhoto,
} = require('../controllers/restaurantAccountController');

// Public — no auth
router.post('/register', registerRestaurant);

// Authenticated restaurant routes
router.get('/me', authenticate, requireRestaurant, getMyProfile);
router.put('/hours', authenticate, requireRestaurant, updateHours);
router.put('/info', authenticate, requireRestaurant, updateInfo);
router.put('/announcement', authenticate, requireRestaurant, updateAnnouncement);
router.get('/stats', authenticate, requireRestaurant, getStats);
router.get('/analytics', authenticate, requireRestaurant, getAnalytics);
// Claude çağrısı: kullanıcı başına AI hız sınırı + serviste günlük önbellek.
router.get('/report', authenticate, requireRestaurant, aiRateLimit, getWeeklyReport);
router.get('/occupancy', authenticate, requireRestaurant, getOccupancy);
router.get('/reviews', authenticate, requireRestaurant, getMyReviews);

// Fotoğraf yükleme (S3 presigned URL) — S10-2
router.post('/photos/upload-url', authenticate, requireRestaurant, createPhotoUploadUrl);

// Foto galerileri (RESTAURANT / PRODUCT) — S10-3
router.post('/photos', authenticate, requireRestaurant, addPhoto);
router.get('/photos', authenticate, requireRestaurant, listPhotos);
router.delete('/photos/:id', authenticate, requireRestaurant, deletePhoto);

// Menu
router.post('/menu', authenticate, requireRestaurant, uploadMenuItem);
router.delete('/menu/:itemId', authenticate, requireRestaurant, deleteMenuItem);

// Review replies
router.post('/reviews/:reviewId/reply', authenticate, requireRestaurant, replyToReview);
router.delete('/reviews/:reviewId/reply', authenticate, requireRestaurant, deleteReply);

// Discount
router.put('/discount', authenticate, requireRestaurant, updateDiscount);
router.post('/discount/activate', authenticate, requireRestaurant, activateInstantDiscount);
router.delete('/discount/deactivate', authenticate, requireRestaurant, deactivateInstantDiscount);

// Anlık kampanya gönderimi (S5-3) — günde 1
router.post('/campaign', authenticate, requireRestaurant, sendCampaign);

// Menu data (accessible to authenticated users for viewing)
router.get('/menu/:itemId/data', authenticate, getMenuItemData);

module.exports = router;
