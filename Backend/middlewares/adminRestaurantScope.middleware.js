import mongoose from "mongoose";
import Restaurant from "../models/Restaurant.model.js";
import { loadRestaurantTestMode, runWithTestMode } from "../utils/testMode.js";

/*
 * Lets an admin use restaurant-scoped endpoints (billing, tables) for ONE of
 * their own restaurants. The admin sends the restaurant in the
 * `x-restaurant-id` header. The restaurant must belong to that admin; it is
 * then used as req.user.restaurant, so the existing accountant controllers
 * work unchanged. Other roles pass straight through.
 *
 * required = true  -> an admin request without the header is rejected.
 * required = false -> an admin request without the header is left as it was
 *                     (e.g. the all-restaurants billing history).
 */
const adminRestaurantScope = (required = true) => async (req, res, next) => {
  try {
    if (req.user?.role !== "admin") return next();

    const restaurantId = String(
      req.headers["x-restaurant-id"] || req.query.restaurantId || ""
    ).trim();

    if (!restaurantId) {
      if (!required) return next();
      return res.status(400).json({
        success: false,
        message: "Select a restaurant first",
      });
    }

    if (!mongoose.Types.ObjectId.isValid(restaurantId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid restaurant",
      });
    }

    const restaurant = await Restaurant.findOne({
      _id: restaurantId,
      admin: req.user.id,
    })
      .select("_id")
      .lean();

    if (!restaurant) {
      return res.status(403).json({
        success: false,
        message: "This restaurant does not belong to your account",
      });
    }

    req.user.restaurant = restaurant._id;
    req.scopedRestaurantId = restaurant._id;

    // auth ran its test-mode lookup for the admin's own restaurant; redo it
    // for the restaurant actually being billed.
    req.testMode = await loadRestaurantTestMode(restaurant._id);
    return runWithTestMode(req.testMode, next);
  } catch (err) {
    return res.status(500).json({
      success: false,
      message: "Could not verify restaurant",
    });
  }
};

export default adminRestaurantScope;
