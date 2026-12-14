(() => {
  const params = new URLSearchParams(location.search);
  const mode = params.get("mode") === "defect" ? "defect" : "healthy";
  const defects = {
    // arithmetic: qty * price should be total; defect uses qty + price
    arithmetic: mode === "defect",
    // required validation: allow empty SKU in defect mode
    required: mode === "defect",
    // sort: ascending claimed but sorts descending in defect mode
    sort: mode === "defect",
    // persistence: create customer UI success but list loses it after "reload" in defect mode
    persistence: mode === "defect",
    // async: order status flips back to Pending after delay in defect mode
    async: mode === "defect",
  };

  const state = {
    products: [
      { id: "p1", sku: "HW-100", name: "Sensor Kit", category: "Hardware", price: 40, stock: 12 },
      { id: "p2", sku: "SW-200", name: "Analytics Pro", category: "Software", price: 90, stock: 50 },
      { id: "p3", sku: "AC-300", name: "Cable Pack", category: "Accessory", price: 15, stock: 80 },
      { id: "p4", sku: "HW-110", name: "Gateway Hub", category: "Hardware", price: 120, stock: 7 },
      { id: "p5", sku: "SW-210", name: "Mobile Companion", category: "Software", price: 25, stock: 200 },
    ],
    customers: [
      { id: "c1", name: "Ada Lovelace", email: "ada@example.com" },
      { id: "c2", name: "Grace Hopper", email: "grace@example.com" },
    ],
    orders: [],
    filter: null,
    search: "",
    sortAsc: true,
    tax: false,
    ghostCustomers: [],
  };

  const el = (id) => document.getElementById(id);
  const qs = (sel) => document.querySelector(sel);

  function route() {
    const hash = (location.hash || "#/dashboard").replace("#/", "");
    for (const s of document.querySelectorAll("[data-screen]")) {
      s.hidden = s.dataset.screen !== hash;
    }
    render();
  }

  function visibleProducts() {
    let rows = [...state.products];
    if (state.filter) rows = rows.filter((p) => p.category === state.filter);
    if (state.search) {
      const q = state.search.toLowerCase();
      rows = rows.filter((p) => `${p.sku} ${p.name}`.toLowerCase().includes(q));
    }
    rows.sort((a, b) => (state.sortAsc ? a.price - b.price : b.price - a.price));
    if (defects.sort && state.sortAsc) {
      // Defect: UI claims ascending after click but remains descending
      rows.sort((a, b) => b.price - a.price);
    }
    return rows;
  }

  function renderProducts() {
    const body = el("product-rows");
    body.innerHTML = "";
    for (const p of visibleProducts()) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${p.sku}</td><td>${p.name}</td><td>${p.category}</td><td data-price="${p.price}">${p.price.toFixed(2)}</td><td>${p.stock}</td><td><button type="button" data-testid="open-${p.id}">Details</button></td>`;
      body.appendChild(tr);
    }
  }

  function renderCustomers() {
    const list = el("customer-list");
    list.innerHTML = "";
    for (const c of state.customers) {
      const li = document.createElement("li");
      li.textContent = `${c.name} <${c.email}>`;
      li.dataset.testid = `customer-${c.id}`;
      list.appendChild(li);
    }
  }

  function renderOrders() {
    const cust = qs('[data-testid="order-customer"]');
    const prod = qs('[data-testid="order-product"]');
    cust.innerHTML = state.customers.map((c) => `<option value="${c.id}">${c.name}</option>`).join("");
    prod.innerHTML = state.products.map((p) => `<option value="${p.id}">${p.name} ($${p.price})</option>`).join("");
    const body = el("order-rows");
    body.innerHTML = "";
    for (const o of state.orders) {
      const c = state.customers.find((x) => x.id === o.customerId);
      const p = state.products.find((x) => x.id === o.productId);
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${o.id}</td><td>${c?.name ?? "?"}</td><td>${p?.name ?? "?"}</td><td>${o.qty}</td><td data-testid="order-total-${o.id}">${o.total.toFixed(2)}</td>`;
      body.appendChild(tr);
    }
  }

  function renderStats() {
    qs('[data-testid="stat-products"]').textContent = String(state.products.length);
    qs('[data-testid="stat-orders"]').textContent = String(state.orders.length);
    qs('[data-testid="stat-customers"]').textContent = String(state.customers.length);
    qs('[data-testid="mode-label"]').textContent = `Mode: ${mode}`;
  }

  function render() {
    renderProducts();
    renderCustomers();
    renderOrders();
    renderStats();
  }

  el("product-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const sku = String(fd.get("sku") || "").trim();
    const name = String(fd.get("name") || "").trim();
    const price = Number(fd.get("price"));
    const stock = Number(fd.get("stock"));
    const category = String(fd.get("category") || "Hardware");
    if (!defects.required && (!sku || !name || !(price >= 0) || Number.isNaN(stock))) {
      el("product-msg").textContent = "Required fields missing";
      el("product-msg").className = "bad";
      return;
    }
    if (defects.required && !sku) {
      // Defect: accepts empty SKU
      el("product-msg").textContent = "Product saved";
      el("product-msg").className = "ok";
      state.products.push({
        id: `p${state.products.length + 1}`,
        sku: "",
        name: name || "Unnamed",
        category,
        price: Number.isFinite(price) ? price : 0,
        stock: Number.isFinite(stock) ? stock : 0,
      });
      e.target.reset();
      render();
      return;
    }
    state.products.push({
      id: `p${state.products.length + 1}`,
      sku,
      name,
      category,
      price,
      stock,
    });
    el("product-msg").textContent = "Product saved";
    el("product-msg").className = "ok";
    e.target.reset();
    render();
  });

  qs('[data-testid="sort-price"]').addEventListener("click", () => {
    state.sortAsc = true;
    renderProducts();
  });
  qs('[data-testid="filter-hardware"]').addEventListener("click", () => {
    state.filter = "Hardware";
    renderProducts();
  });
  qs('[data-testid="clear-filter"]').addEventListener("click", () => {
    state.filter = null;
    renderProducts();
  });
  qs('[data-testid="product-search"]').addEventListener("input", (e) => {
    state.search = e.target.value;
    renderProducts();
  });

  el("customer-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get("name") || "").trim();
    const email = String(fd.get("email") || "").trim();
    if (!name || !email) {
      el("customer-msg").textContent = "Name and email required";
      el("customer-msg").className = "bad";
      return;
    }
    const customer = { id: `c${Date.now()}`, name, email };
    if (defects.persistence) {
      el("customer-msg").textContent = "Customer saved successfully";
      el("customer-msg").className = "ok";
      state.ghostCustomers.push(customer);
      // UI shows temporarily then drops on next render cycle
      state.customers.push(customer);
      renderCustomers();
      setTimeout(() => {
        state.customers = state.customers.filter((c) => c.id !== customer.id);
        renderCustomers();
        renderStats();
      }, 400);
      e.target.reset();
      return;
    }
    state.customers.push(customer);
    el("customer-msg").textContent = "Customer saved successfully";
    el("customer-msg").className = "ok";
    e.target.reset();
    render();
  });

  el("order-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const customerId = String(fd.get("customerId"));
    const productId = String(fd.get("productId"));
    const qty = Number(fd.get("qty") || 1);
    const product = state.products.find((p) => p.id === productId);
    if (!product) return;
    let total = qty * product.price;
    if (defects.arithmetic) total = qty + product.price;
    if (state.tax) total = total * 1.1;
    const order = {
      id: `o${state.orders.length + 1}`,
      customerId,
      productId,
      qty,
      total,
      status: "Confirmed",
    };
    state.orders.push(order);
    qs('[data-testid="order-subtotal"]').textContent = total.toFixed(2);
    el("order-msg").textContent = `Order ${order.id} ${order.status}`;
    el("order-msg").className = "ok";
    renderOrders();
    renderStats();
    if (defects.async) {
      setTimeout(() => {
        order.status = "Pending";
        el("order-msg").textContent = `Order ${order.id} ${order.status}`;
        el("order-msg").className = "bad";
      }, 600);
    }
  });

  qs('[data-testid="tax-enabled"]').addEventListener("change", (e) => {
    state.tax = e.target.checked;
  });

  window.addEventListener("hashchange", route);
  route();
})();
