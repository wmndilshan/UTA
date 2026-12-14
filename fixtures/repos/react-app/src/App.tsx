import { Link, Route, Routes, useNavigate } from "react-router-dom"
import { LoginPage } from "./pages/LoginPage"
import { OrdersPage } from "./pages/OrdersPage"

export function Home() {
  return <h1>Home</h1>
}

export function App() {
  return (
    <div>
      <nav>
        <Link to="/login" data-testid="nav-login">Login</Link>
      </nav>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/login" element={<LoginPage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/:orderId" element={<OrdersPage />} />
      </Routes>
    </div>
  )
}
