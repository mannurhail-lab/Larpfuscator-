PSU_MAX_SECURITY_START()
local t = {}
for i = 1, 5 do t[i] = i * 2 end
local s = 0
for i = 1, #t do s = s + t[i] end
print(s)
PSU_MAX_SECURITY_END()
print("after")
