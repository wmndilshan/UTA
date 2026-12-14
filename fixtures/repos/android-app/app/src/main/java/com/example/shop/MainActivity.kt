package com.example.shop

import androidx.activity.ComponentActivity
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.navigation.NavHostController
import androidx.navigation.compose.composable

class MainActivity : ComponentActivity()

@Composable
fun CartScreen(nav: NavHostController) {
  Button(onClick = { nav.navigate("checkout") }, modifier = Modifier.testTag("checkout_button")) {
    Text("Checkout")
  }
  Button(onClick = {}, contentDescription = "Remove item") {
    Text("Remove")
  }
  composable("cart") {}
  composable("checkout") {}
  composable("order/{id}") {}
}
