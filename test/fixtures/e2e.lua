local function fib(n)
  if n < 2 then return n end
  return fib(n - 1) + fib(n - 2)
end

local t = {}
for i = 1, 10 do
  t[i] = i * 2
end

local x, y = 1, 2
if x < y and y > 0 then
  x = x + y
elseif x == y then
  x = 0
else
  x = x - 1
end

print(fib(10), t[5], x)
