import { useNavigate } from "react-router-dom"

export function LoginPage() {
  const navigate = useNavigate()
  return (
    <form onSubmit={(e) => { e.preventDefault(); navigate("/orders") }}>
      <input name="email" data-testid="email" aria-label="Email" required />
      <input name="password" type="password" data-testid="password" aria-label="Password" required />
      <button type="submit" data-testid="login-submit">Sign in</button>
    </form>
  )
}
