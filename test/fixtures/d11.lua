local obj = {v = 1}
function obj:m(x) return self.v + x end
print(obj:m(2))
