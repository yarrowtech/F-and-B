/*
 * Admin billing works on one restaurant at a time. The chosen restaurant is
 * kept in sessionStorage so the billing screens (written for accountants,
 * who read their restaurant from the stored login) and the API client both
 * use the restaurant the admin picked. Nothing changes for other roles.
 */
const KEY = "adminBillingRestaurant";

const readUser = () => {
  try {
    return JSON.parse(localStorage.getItem("user") || "{}") || {};
  } catch {
    return {};
  }
};

export const getBillingScope = () => {
  if (readUser()?.role !== "admin") return "";
  return sessionStorage.getItem(KEY) || "";
};

export const setBillingScope = (restaurantId) => {
  if (restaurantId) sessionStorage.setItem(KEY, String(restaurantId));
  else sessionStorage.removeItem(KEY);
};

/* The logged-in user, with `restaurant` replaced by the admin's pick. */
export const scopedUser = () => {
  const user = readUser();
  const scope = getBillingScope();
  if (!scope) return user;
  return { ...user, restaurant: scope, restaurantId: scope };
};
