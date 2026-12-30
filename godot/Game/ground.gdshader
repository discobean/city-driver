shader_type spatial;
// Tarmac with a 5 m grid, and a heavier line every 25 m, so speed, direction and slope can be seen.
uniform vec3 base : source_color = vec3(0.305, 0.309, 0.319);
uniform float stripes = 0.0;		// 1 draws bars across, for ramps and humps
varying vec3 place;

float grid(vec2 p, float spacing, float width) {
	vec2 cell = abs(fract(p / spacing - 0.5) - 0.5) * spacing;
	vec2 blur = fwidth(p);
	vec2 line = 1.0 - smoothstep(vec2(width), vec2(width) + blur * 1.5, cell);
	return max(line.x, line.y) * clamp(1.0 - max(blur.x, blur.y) / spacing * 2.0, 0.0, 1.0);
}

void vertex() {
	place = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	float line = max(grid(place.xz, 5.0, 0.02) * 0.35, grid(place.xz, 25.0, 0.05) * 0.8);
	// Higher ground is a little lighter.
	vec3 ground = base * (1.0 + clamp(place.y * 0.07, -0.35, 0.5));
	float bar = step(0.5, fract(place.z)) * stripes * clamp(1.0 - fwidth(place.z) * 2.0, 0.0, 1.0);
	ALBEDO = mix(mix(ground, vec3(0.75, 0.42, 0.12), bar * 0.6), vec3(0.4, 0.42, 0.45), line);
	ROUGHNESS = 0.95;
}
