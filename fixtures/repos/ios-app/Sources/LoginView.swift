import SwiftUI

struct LoginView: View {
  var body: some View {
    VStack {
      TextField("Email", text: .constant(""))
        .accessibilityIdentifier("email_field")
      Button("Sign in") {}
        .accessibilityIdentifier("sign_in")
      NavigationLink("Forgot password") {
        Text("Reset")
      }
    }
  }
}
