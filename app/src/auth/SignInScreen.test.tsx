// @vitest-environment jsdom
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { describe, expect, test, vi } from "vitest"

const mockSignIn = vi.fn()

vi.mock("@convex-dev/auth/react", () => ({
  useAuthActions: () => ({ signIn: mockSignIn, signOut: vi.fn() }),
}))

import { SignInScreen } from "./SignInScreen"

describe("SignInScreen", () => {
  test("renders the Google sign-in button", () => {
    render(<SignInScreen />)
    expect(
      screen.getByRole("button", { name: /sign in with google/i }),
    ).toBeInTheDocument()
  })

  test("clicking the button signs in with Google and returns to this origin", async () => {
    mockSignIn.mockClear()
    mockSignIn.mockResolvedValueOnce(undefined)
    window.history.pushState({}, "", "/")
    render(<SignInScreen />)
    await userEvent.click(
      screen.getByRole("button", { name: /sign in with google/i }),
    )
    expect(mockSignIn).toHaveBeenCalledWith("google", { redirectTo: window.location.origin })
  })

  test("preserves deep-link path and query string on redirect and surfaces sign-in errors", async () => {
    mockSignIn.mockClear()
    mockSignIn.mockRejectedValueOnce(new Error("Popup blocked"))
    window.history.pushState({}, "", "/saved?tag=music")
    render(<SignInScreen />)
    const button = screen.getByRole("button", { name: /sign in with google/i })
    await userEvent.click(button)
    expect(mockSignIn).toHaveBeenCalledWith("google", {
      redirectTo: `${window.location.origin}/saved?tag=music`,
    })
    expect(await screen.findByRole("alert")).toHaveTextContent("Popup blocked")
    expect(button).not.toBeDisabled()
  })
})
