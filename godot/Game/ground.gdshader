shader_type spatial;
// Tarmac with a 5 m grid, and a heavier line every 25 m, so speed and direction can be seen.
varying vec2 place;

float grid(vec2 p, float spacing, float width) {
	vec2 cell = abs(fract(p / spacing - 0.5) - 0.5) * spacing;
	vec2 blur = fwidth(p);
	vec2 line = 1.0 - smoothstep(vec2(width), vec2(width) + blur * 1.5, cell);
	return max(line.x, line.y) * clamp(1.0 - max(blur.x, blur.y) / spacing * 2.0, 0.0, 1.0);
}

void vertex() {
	place = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xz;
}

void fragment() {
	float line = max(grid(place, 5.0, 0.02) * 0.35, grid(place, 25.0, 0.05) * 0.8);
	ALBEDO = mix(vec3(0.075, 0.077, 0.082), vec3(0.4, 0.42, 0.45), line);
	ROUGHNESS = 0.95;
}
