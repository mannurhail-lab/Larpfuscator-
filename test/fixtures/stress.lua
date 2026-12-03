-- varargs & multiple returns
local function sum(...)
  local n = select('#', ...)
  local t = 0
  for i = 1, n do t = t + select(i, ...) end
  return t, n
end
-- closures / upvalues
local function counter()
  local c = 0
  return function() c = c + 1; return c end
end
-- methods & tables
local mt = {}
mt.__index = mt
mt.__add = function(a, b) return a.v + b.v end
local function new(v) return setmetatable({ v = v }, mt) end
-- string ops
local s = ("hello %s %d"):format("world", 42)
-- generic for
local keys = {}
for k, v in pairs({ a = 1, b = 2, c = 3 }) do keys[#keys + 1] = k end
table.sort(keys)
-- recursion + tail-ish
local function fact(n) if n <= 1 then return 1 end return n * fact(n - 1) end
-- repeat/until, break
local i = 0
repeat i = i + 1 until i >= 5
while true do i = i - 1; if i <= 0 then break end end
-- multiple assignment & string escape
local a, b, c = 1, "two", [==[three]==]
local q = math.floor(a + 0.5)
print(sum(1, 2, 3, 4))
print(counter()(), counter()())
print(new(10) + new(20))
print(s)
print(table.concat(keys, ","))
print(fact(6), i, a, b, c, q)
