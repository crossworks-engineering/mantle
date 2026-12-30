# Adds up what the guard refused, from the lines of its access log
# (guard/*/global.caddy): one row an address and reason, with the time of the
# first request, how many there were, and the path of the first one:
#   <unix time> TAB <address> TAB list|attack|ban TAB <count> TAB <path>
# A line `tick` gives the rows to the command `out` and starts again.
# Without `out` they are printed at the end.
#
# In a log line a quote inside a value is written \", so "name":" is the field.
function field(name, i, rest) {
	i = index($0, "\"" name "\":\"")
	if (!i) return ""
	rest = substr($0, i + length(name) + 4)
	return substr(rest, 1, index(rest, "\"") - 1)
}
function flush(k) {
	for (k in count) {
		if (out) print first[k] "\t" k "\t" count[k] "\t" path[k] | out
		else print first[k] "\t" k "\t" count[k] "\t" path[k]
	}
	if (out) { printf "" | out; close(out) } # with no rows too: the box is there
	split("", count); split("", first); split("", path); rows = 0
}
$0 == "tick" { flush(); next }
index($0, "\"guard\":\"") {
	why = field("guard")
	why = why == "CAPI" || why == "lists" ? "list" : why == "appsec" ? "attack" : "ban"
	k = field("client_ip") "\t" why
	if (k in count) { count[k]++; next }
	if (rows >= 2000) next # a flood from many addresses does not fill the memory
	rows++; count[k] = 1
	match($0, /"ts":[0-9]+/); first[k] = substr($0, RSTART + 5, RLENGTH - 5)
	# No long word leaves the box: it can be the secret part of a share link.
	p = field("uri"); gsub(/\\.?/, "", p); gsub(/[A-Za-z0-9_-]{20,}/, "*", p)
	path[k] = substr(p, 1, 200)
}
END { if (!out) flush() }
