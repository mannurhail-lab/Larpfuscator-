local function outer(x)
  local y = x + 1
  return function(z) return z + y end
end
print(outer(1)(10))
