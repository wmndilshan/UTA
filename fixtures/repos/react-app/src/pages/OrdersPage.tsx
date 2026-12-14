import { fetchOrders } from "../api"

export function OrdersPage() {
  return (
    <div>
      <h1>Orders</h1>
      <button data-testid="refresh-orders" onClick={() => fetchOrders()}>Refresh</button>
    </div>
  )
}
