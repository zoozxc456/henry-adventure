---
title: Vue 後台的登入與權限：路由守衛、選單過濾與登入過期
description: "重新整理後為什麼明明登入了還是被踢回登入頁？角色權限要寫在每一頁，還是集中在路由？選單要前端過濾，還是由後端回傳再 addRoute？操作到一半登入過期怎麼處理？這篇用 Vue Router、Pinia 與 ASP.NET Core 做出一套前後端對得起來的登入與權限"
pubDate: 2026-12-25
tags: [vue, vue-router, authentication]
series: vue
seriesOrder: 15
---

後台上線後最常見的兩張問題單：「我明明登入了，按 F5 就被踢回登入頁」，以及「一般員工看不到退款按鈕，但他把網址貼上去就進得去」，前者是守衛比使用者資料早執行，後者是權限散落在各頁，漏掉一頁就是一個洞

[路由那篇](/posts/vue-router-data-loading/)只處理了登入與未登入，這一篇補上後台真正需要的部分：重新整理後還原使用者、權限寫在哪裡、選單怎麼跟著變、登入過期怎麼回來，最後是後端必須自己擋的那一層，前端用 Vitest 測守衛，再用 Playwright 開瀏覽器接上真正的 ASP.NET Core 跑過整個流程

## 先分清楚三件事

| 問題 | 誰決定 | 出錯時的狀態碼 |
| --- | --- | --- |
| 你是誰 | 後端看 Cookie | 401 |
| 你能不能做這件事 | 後端看權限 | 403 |
| 畫面要不要顯示 | 前端看後端給的權限清單 | 沒有，純粹是體驗 |

第三列只是讓使用者不要點到注定失敗的按鈕，前端的程式碼與狀態都在使用者的電腦上，改得掉也繞得過，所以順序是先把後端做對，再讓前端跟著後端給的清單顯示

權限用 `orders.refund` 這種「動作」命名，不要在程式碼裡判斷角色名稱，寫成 `role === 'manager'` 的話，之後多一個「副店長」就要翻遍整個專案，角色對應到哪些權限，交給後端的資料決定

## 後端：發 Cookie、回傳目前使用者、逐一檢查

登入狀態放在 `HttpOnly` Cookie，JavaScript 讀不到，為什麼不放 localStorage 見[瀏覽器儲存機制](/posts/browser-storage/)，最小的 `Program.cs` 如下：

```csharp
using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;

var builder = WebApplication.CreateBuilder(args);

builder.Services
    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(o =>
    {
        o.Cookie.SameSite = SameSiteMode.Lax;
        o.ExpireTimeSpan = TimeSpan.FromHours(8);
        // API 只回狀態碼，不要轉址到登入頁
        o.Events.OnRedirectToLogin = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return Task.CompletedTask;
        };
        o.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    });

builder.Services.AddAuthorizationBuilder()
    .AddPolicy("orders.read", p => p.RequireClaim("permission", "orders.read"))
    .AddPolicy("orders.refund", p => p.RequireClaim("permission", "orders.refund"));

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

app.MapPost("/api/login", async (LoginRequest req, HttpContext http) =>
{
    // 示範用的帳號，正式環境查資料庫並比對密碼雜湊
    if (req.Password != "demo" || !Demo.Users.TryGetValue(req.Account, out var permissions))
        return Results.Unauthorized();

    var claims = permissions.Select(p => new Claim("permission", p))
        .Prepend(new Claim(ClaimTypes.Name, req.Account));
    var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
    await http.SignInAsync(new ClaimsPrincipal(identity));
    return Results.Ok(new Me(req.Account, permissions));
});

app.MapPost("/api/logout", async (HttpContext http) =>
{
    await http.SignOutAsync();
    return TypedResults.NoContent();
});

var api = app.MapGroup("/api").RequireAuthorization();

api.MapGet("/me", (ClaimsPrincipal user) => TypedResults.Ok(new Me(
    user.Identity!.Name!,
    user.FindAll("permission").Select(c => c.Value).ToArray())));

api.MapGet("/orders", () => TypedResults.Ok(new[] { new Order(1, 990), new Order(2, 500) }))
    .RequireAuthorization("orders.read");

api.MapPost("/orders/{id:int}/refund", (int id) => TypedResults.NoContent())
    .RequireAuthorization("orders.refund");

app.Run();

record LoginRequest(string Account, string Password);
record Me(string Name, string[] Permissions);
record Order(int Id, decimal Total);

static class Demo
{
    public static readonly Dictionary<string, string[]> Users = new()
    {
        ["staff"] = ["orders.read"],
        ["manager"] = ["orders.read", "orders.refund", "staff.manage"],
    };
}
```

- **`/api/me` 是前端還原登入狀態的唯一來源**：Cookie 讀不到，所以重新整理後只能問後端「我是誰、能做什麼」
- **每個端點自己宣告需要的權限**：`MapGroup` 讓整組都要登入，個別端點再加上權限，漏寫權限時至少還擋得住沒登入的人
- **401 與 403 要真的回狀態碼**：Cookie 驗證原本會把沒登入的請求 302 轉到登入頁，`fetch` 會跟著轉過去拿到一段 HTML，.NET 10 起[部分 API 端點會自動改回 401](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/api-endpoint-auth)，但宣告回傳 `IResult` 或字串的端點不在內，實測回傳 `Results.NoContent()` 的端點仍然是 302，所以這裡直接改掉兩個事件，舊版 .NET 也適用

用 `curl` 以只有 `orders.read` 的 staff 測試，結果是：沒帶 Cookie 時三個端點都回 401，登入後 `/api/orders` 回 200，`/api/orders/1/refund` 回 403

這個寫法把權限存進登入當下的 Cookie，之後在後台改了某人的權限，要等他重新登入才生效，停用帳號也一樣，需要立即生效就在 [`ValidatePrincipal`](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/cookie#react-to-back-end-changes) 事件比對資料庫，代價是每個請求多一次查詢，通常會加短時間的快取

權限也只回答「能不能退款」，回答不了「能不能退**這一張**訂單」，有分店或業務歸屬時，端點裡還要檢查那筆資料是不是他管的

## 前端：請求函式統一處理 401

```ts
export class ApiError extends Error {
  constructor(public status: number, public body: unknown) {
    super(`HTTP ${status}`)
  }
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init)
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null))
  return res.status === 204 ? (undefined as T) : res.json()
}

// 登入後的頁面都用這一個，登入過期時統一回登入頁
export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  try {
    return await request<T>(url, init)
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) goLogin()
    throw e
  }
}

function goLogin() {
  const here = location.pathname + location.search
  location.assign(`/login?redirect=${encodeURIComponent(here)}`)
}
```

401 只在這裡處理一次，頁面不用各自判斷，`request` 與 `api` 分成兩個是有原因的：登入時密碼打錯也是 401，那時要顯示錯誤，不能再跳一次登入頁

這裡用 `location.assign` 整頁跳轉，而不是 `router.push`，因為登入過期後，下一個登入的可能是另一個人，整頁重新載入會清掉所有 store 與快取，不會讓後面的人看到前一位的資料，代價是填到一半的表單會消失，長表單要先把草稿存進 `sessionStorage`，或改成在原頁跳出登入視窗

## 前端：目前使用者放在 store

```ts
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { ApiError, request } from '../api'

export interface Me {
  name: string
  permissions: string[]
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<Me | null>(null)
  let loading: Promise<void> | undefined

  async function load() {
    try {
      user.value = await request<Me>('/api/me')
    } catch (e) {
      // 401 是「沒登入」，其他錯誤是「不知道有沒有登入」，不能混在一起
      if (!(e instanceof ApiError && e.status === 401)) throw e
      user.value = null
    }
  }

  // 整個應用只載入一次，同時呼叫也共用同一個請求，失敗才允許重試
  function ensureLoaded() {
    return (loading ??= load().catch((e) => {
      loading = undefined
      throw e
    }))
  }

  async function login(account: string, password: string) {
    user.value = await request<Me>('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account, password }),
    })
  }

  async function logout() {
    await request('/api/logout', { method: 'POST' })
    location.assign('/login') // 整頁重新載入，順便清掉記憶體裡所有的 store
  }

  function can(permission?: string) {
    return !permission || !!user.value?.permissions.includes(permission)
  }

  return { user, ensureLoaded, login, logout, can }
})
```

`ensureLoaded` 是「按 F5 被踢出去」的解法，兩個細節不能省：

- **存的是 Promise，不是布林值**：布林值只能說「載過了沒」，存 Promise 才能讓後來的人等同一個請求
- **只有 401 算沒登入**：後端重啟時的 503 或斷網，代表的是「不知道」，把它當成沒登入，每次部署就會把所有人踢回登入頁

如果後端用的是 JWT，access token 放在記憶體，重新整理後一樣會消失，做法相同，只是 `load` 要先用 `HttpOnly` Cookie 裡的 refresh token 換一張新的

## 路由、權限與選單共用一份設定

```ts
import { createRouter, createWebHistory, type RouteRecordRaw, type RouterHistory } from 'vue-router'
import { useAuthStore } from './stores/auth'

declare module 'vue-router' {
  interface RouteMeta {
    public?: boolean // 不用登入就能看
    permission?: string // 需要的權限，沒寫代表登入即可
    menu?: string // 有寫才出現在選單，值是選單文字
  }
}

export const pages: RouteRecordRaw[] = [
  { path: '', name: 'home', component: () => import('./pages/Home.vue'), meta: { menu: '首頁' } },
  {
    path: 'orders',
    name: 'orders',
    component: () => import('./pages/Orders.vue'),
    meta: { menu: '訂單', permission: 'orders.read' },
  },
  {
    path: 'staff',
    name: 'staff',
    component: () => import('./pages/Staff.vue'),
    meta: { menu: '員工', permission: 'staff.manage' },
  },
  { path: 'forbidden', name: 'forbidden', component: () => import('./pages/Forbidden.vue') },
]

// 只接受站內路徑，擋掉 //evil.example 這類網址
export const safeRedirect = (v: unknown) =>
  typeof v === 'string' && /^\/(?![/\\])/.test(v) ? v : '/'

export function makeRouter(history: RouterHistory = createWebHistory()) {
  const router = createRouter({
    history,
    routes: [
      { path: '/login', name: 'login', component: () => import('./pages/Login.vue'), meta: { public: true } },
      { path: '/error', name: 'error', component: () => import('./pages/LoadError.vue'), meta: { public: true } },
      { path: '/', component: () => import('./pages/AdminLayout.vue'), children: pages },
      { path: '/:pathMatch(.*)*', name: 'not-found', component: () => import('./pages/NotFound.vue') },
    ],
  })

  router.beforeEach(async (to) => {
    if (to.meta.public) return true

    const auth = useAuthStore()
    try {
      await auth.ensureLoaded()
    } catch {
      return { name: 'error', query: { redirect: to.fullPath } }
    }
    if (!auth.user) return { name: 'login', query: { redirect: to.fullPath } }
    // 每一層路由的權限都要檢查，只看 to.meta 的話，子路由的設定會蓋掉父層
    if (!to.matched.every((r) => auth.can(r.meta.permission))) return { name: 'forbidden' }
    return true
  })

  return router
}
```

- **預設要登入，公開頁才標記**：反過來寫成 `requiresAuth: true`，新頁面忘了加就等於公開，這裡忘了加最多是多要求一次登入
- **檢查 `to.matched`，不是 `to.meta`**：`to.meta` 是父子路由合併後的結果，子路由寫了自己的 `permission` 就會蓋掉父層的，兩層都要過才對
- **錯誤頁與登入頁都用 `safeRedirect`**：`redirect` 來自網址，任何人都能改，沒檢查就會變成開放重導向

選單從同一份 `pages` 過濾出來，權限只寫一次，不會發生「選單看不到、網址進得去」：

```vue
<script setup lang="ts">
import { computed } from 'vue'
import { useAuthStore } from '../stores/auth'
import { pages } from '../router'

const auth = useAuthStore()
const menu = computed(() => pages.filter((p) => p.meta?.menu && auth.can(p.meta.permission)))
</script>

<template>
  <nav aria-label="主選單">
    <ul>
      <li v-for="p in menu" :key="String(p.name)">
        <RouterLink :to="{ name: p.name }">{{ p.meta?.menu }}</RouterLink>
      </li>
    </ul>
  </nav>
  <p>{{ auth.user?.name }} <button type="button" @click="auth.logout()">登出</button></p>
  <main><RouterView /></main>
</template>
```

登入頁成功後用 `replace` 回到原本的網址，按上一頁才不會又回到登入頁：

```ts
async function submit() {
  error.value = ''
  try {
    await auth.login(account.value, password.value)
  } catch (e) {
    error.value =
      e instanceof ApiError && e.status === 401 ? '帳號或密碼錯誤' : '登入失敗，請稍後再試'
    return
  }
  await router.replace(safeRedirect(route.query.redirect))
}
```

`/error` 頁放一個「重試」按鈕，同樣呼叫 `router.replace(safeRedirect(route.query.redirect))`，因為 `ensureLoaded` 失敗後會清掉 Promise，重試時就會重新請求

## 按鈕的權限，以及 403

頁面內的按鈕用同一個 `can`，沒有權限就不顯示，但送出時仍然要處理 403，因為權限可能在頁面開著的時候被收回：

```vue
<script setup lang="ts">
async function refund(id: number) {
  try {
    await api(`/api/orders/${id}/refund`, { method: 'POST' })
    message.value = `訂單 ${id} 已退款`
  } catch (e) {
    message.value =
      e instanceof ApiError && e.status === 403 ? '你沒有退款的權限' : '退款失敗，請稍後再試'
  }
}
</script>

<template>
  <button v-if="auth.can('orders.refund')" type="button" @click="refund(o.id)">退款</button>
</template>
```

403 不要導回登入頁，他已經登入了，重新登入也不會多出權限，只會在兩頁之間打轉

## 前端過濾還是 addRoute

網路上很多後台範本由後端回傳選單，前端再用 `router.addRoute` 動態註冊，兩種做法的差別：

| 面向 | 前端 meta 過濾 | 後端回傳加 addRoute |
| --- | --- | --- |
| 路由定義 | 寫在程式碼，有型別 | 存在資料庫，要對應到元件 |
| 沒權限的網址 | 顯示沒有權限 | 顯示找不到頁面 |
| 重新整理 | 等使用者資料即可 | 要先註冊完再重新導航 |
| 調整選單 | 改程式碼重新部署 | 後台介面直接改 |

**預設用前端過濾**，只有「客戶或管理員要能自己調整選單」是真需求時才用 `addRoute`，它不會比較安全：頁面的 chunk 仍是公開的靜態檔案，真正擋住人的都是 API

用 `addRoute` 時，最容易錯的是註冊完直接放行，這次導航早在守衛執行前就比對完了，結果停在 404，要回傳同一個網址重新比對一次：

```ts
let added = false

router.beforeEach(async (to) => {
  if (added) return true
  for (const r of await fetchRoutes()) router.addRoute(r) // 後端回傳後，轉成路由物件
  added = true // 沒有這個旗標會無限重新導航
  return to.fullPath
})
```

## 測試守衛

守衛的分支多，又都是出錯會很明顯的地方，用 `createMemoryHistory` 加上假的 `fetch` 就能測，每個測試建立新的 Pinia，等於重新整理一次：

```ts
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { makeRouter } from './router'

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status })
const staff = { name: 'staff', permissions: ['orders.read'] }
const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  setActivePinia(createPinia())
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

async function open(path: string) {
  const router = makeRouter(createMemoryHistory())
  await router.push(path)
  return router.currentRoute.value
}

it('重新整理時先等 /api/me，已登入的人留在原頁', async () => {
  fetchMock.mockResolvedValue(reply(200, staff))
  expect((await open('/orders?status=paid')).fullPath).toBe('/orders?status=paid')
})

it('401 才導向登入頁，並帶上原本的網址', async () => {
  fetchMock.mockResolvedValue(reply(401))
  const route = await open('/orders?status=paid')
  expect(route.name).toBe('login')
  expect(route.query.redirect).toBe('/orders?status=paid')
})

it('伺服器錯誤不等於沒登入', async () => {
  fetchMock.mockResolvedValue(reply(503))
  expect((await open('/orders')).name).toBe('error')
})

it('直接輸入沒有權限的網址會被擋下', async () => {
  fetchMock.mockResolvedValue(reply(200, staff))
  expect((await open('/staff')).name).toBe('forbidden')
})
```

登入過期要整頁跳轉，jsdom 做不到，這條流程交給 [Playwright](/posts/playwright-e2e/)：登入後進訂單頁，用 `context.clearCookies()` 模擬過期，按下退款，確認回到登入頁，再登入一次會回到訂單頁

## 前後端不同網域時

開發時用 Vite 的 `server.proxy` 把 `/api` 轉到後端，正式環境讓反向代理做同一件事，瀏覽器看到的就是同一個來源，Cookie 不需要額外設定，如果 API 一定要放在另一個網域，`fetch` 要加 `credentials: 'include'`，後端也要設定允許的來源，見[跨來源請求與 CORS](/posts/fetch-cors/)

用 Cookie 登入，會改變狀態的端點就要防 [CSRF](/posts/csrf-samesite-cookie/)，`SameSite=Lax` 是第一層，不是全部

## 常見陷阱

- **守衛直接讀 `auth.user`**：重新整理後它一定是 `null`，要先等 `ensureLoaded`
- **把權限清單存進 localStorage 加速**：重新整理是快了，但權限被收回後畫面不會更新，使用者也能自己改
- **只在前端藏按鈕**：打開開發者工具就能直接呼叫 API，沒有權限檢查的端點等於公開
- **登出只清 store**：Cookie 還在，重新整理又登入了，一定要呼叫後端登出，再整頁重新載入
- **把權限寫死在元件裡的角色判斷**：角色一變動就要改程式碼，判斷「能做什麼」，不要判斷「是誰」

## 自我檢查

- 能解釋為什麼 `ensureLoaded` 要存 Promise，而且 503 不能當成沒登入嗎
- 能說明 401 與 403 在前端為什麼要有不同的處理嗎
- 能指出選單、路由守衛、API 三個地方，哪一個才是真正的權限檢查嗎
- 能說出什麼情況才值得用 `addRoute`，以及為什麼註冊後要重新導航嗎
