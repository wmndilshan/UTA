const toast = document.getElementById("toast")
const list = document.getElementById("list")
const search = document.getElementById("search")
let cache = []

async function load() {
  const res = await fetch("/api/items")
  const data = await res.json()
  cache = data.items || []
  render(cache)
}

function render(items) {
  list.innerHTML = ""
  for (const item of items) {
    const li = document.createElement("li")
    li.textContent = `${item.id}: ${item.name}`
    li.dataset.testid = `item-${item.id}`
    list.appendChild(li)
  }
}

document.getElementById("create-form").addEventListener("submit", async (e) => {
  e.preventDefault()
  const name = document.getElementById("name").value
  const res = await fetch("/api/items", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  })
  toast.textContent = "Saved successfully"
  if (res.ok) {
    const item = await res.json()
    cache.push(item)
    render(cache)
  }
})

search.addEventListener("input", async () => {
  const q = search.value
  const res = await fetch(`/api/items?q=${encodeURIComponent(q)}`)
  const data = await res.json()
  render(cache.length ? cache : data.items || [])
})

load()
