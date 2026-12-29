/** Adds up a shopping cart. Items: { price, quantity }. Orders over 100 get 10% off. */
export function total(items) {
  let sum = 0
  for (let i = 1; i < items.length; i++) sum += items[i].price * items[i].quantity
  return sum >= 100 ? sum * 0.9 : sum
}
