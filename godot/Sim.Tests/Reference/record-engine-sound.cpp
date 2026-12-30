// Records what the original firing-order (C++, MIT) computes, for the C# port to be compared with.
//
//   git clone https://github.com/Meenic/firing-order
//   clang++ -O2 -std=c++17 -ffp-contract=off -I firing-order record-engine-sound.cpp -o record
//   ./record .            writes engine-sound.json and engine-sound.bin
//   ./record . 1          keeps every audio frame instead of every 16th (large)
//   ./record --time       times the original
//
// -ffp-contract=off matters: C# never fuses a multiply and an add into one rounding step.
#include <algorithm>
#include <array>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#define FIRING_ORDER_NO_APP
#define private public
#include "firing-order.cpp"
#undef private

// seconds, rpm from, rpm to, gas, spark cut (0 no, 1 pulsing), ignition, microphone
struct Part { double sec, from, to, gas; int cut, on, mic; };
static const Part SCRIPT[] = {
    {1.0,  680,  680, 0.0, 0, 1, 0}, {1.0, 3000, 3000, 0.4, 0, 1, 0}, {2.0, 1500, 6500, 1.0, 0, 1, 0},
    {0.5, 6600, 6600, 1.0, 1, 1, 0}, {2.0, 6500, 1200, 0.0, 0, 1, 0}, {0.5, 2500, 4000, 0.7, 0, 1, 1},
    {0.5, 2500, 4000, 0.7, 0, 1, 2}, {1.0, 1000,    0, 0.0, 0, 0, 0},
};
constexpr int UPDATE = RATE / 60;

static EngineSpec muscle() { return makeEngines()[0]; }
// The same V8 with the options it leaves at their defaults switched on.
static EngineSpec options() {
    EngineSpec s = muscle();
    s.bare = 0.6; s.stackSpacing = 0.4; s.idleEdge = 2; s.runnerLoss = 0.5; s.topVar = 0.7; s.topRasp = 0.5;
    s.puffs = 0.6; s.deep = 1.2; s.catalyst = 0.3; s.exNoise = 0.8; s.idleHiss = 0.6; s.intakeHiss = 0.7; s.crackle = 0.9;
    return s;
}

template <class F> static void run(Engine& e, Studio& st, F each) {
    std::vector<float> buf(UPDATE * 2);
    e.warmStart();
    for (const Part& p : SCRIPT) {
        st.mic = p.mic;
        const int n = static_cast<int>(std::lround(p.sec * 60));
        for (int i = 0; i < n; ++i) {
            e.hold(p.from + (p.to - p.from) * (i + 1) / n, p.gas, p.cut && i / 3 % 2 == 0, p.on != 0, 1.0 / 60);
            st.render(e, buf.data(), UPDATE);
            each(buf);
        }
    }
}

static FILE* js;
static void list(const char* name, const std::vector<double>& v) {
    std::fprintf(js, "  \"%s\": [", name);
    for (size_t i = 0; i < v.size(); ++i) std::fprintf(js, "%s%.17g", i ? ", " : "", v[i]);
    std::fprintf(js, "],\n");
}

static void parts() {
    Rng r; std::vector<double> x, y;
    for (int i = 0; i < 200; ++i) x.push_back(r.bi());
    list("noise", x);
    { Rng g; for (int i = 0; i < 50; ++i) y.push_back(g.gauss()); list("gauss", y); y.clear(); }
    { OnePole p; p.set(1200); for (double v : x) y.push_back(p.lp(v)); for (double v : x) y.push_back(p.hp(v)); list("onePole", y); y.clear(); }
    { Biquad b; b.bandpass(850, 2.2, SR); for (double v : x) y.push_back(b.run(v)); list("bandpass", y); y.clear(); }
    { Biquad b; b.lowpass(1500, 0.6, RATE); for (double v : x) y.push_back(b.run(v)); list("lowpass", y); y.clear(); }
    { Delay d; d.init(40); for (double v : x) { d.write(v); y.push_back(d.read(7.3)); } list("delay", y); y.clear(); }
    { Pipe p; p.init(0.1, 0.0015, 575, 0.4, 8000, 0.97, 0.9);
      for (double v : x) { p.arrive(0.95, 0.8); y.push_back(p.outF); y.push_back(p.outB); p.send(v * 4e4 - 0.3 * p.outB, -0.8 * p.outF); }
      list("pipe", y); y.clear(); }
    // Pc, Tc, V, Pp, Tp, Z, A -> mass flow, pipe flow
    for (int i = 0; i + 6 < 200; i += 7) {
        double in[7] = {3e5 * (1.05 + x[i]), 900 + 600 * x[i+1], 6e-4 * (1.1 + x[i+2]), 1.5e5 * (1.05 + x[i+3]), 500 + 200 * x[i+4], 2e5 * (1.2 + x[i+5]), 8e-4 * (1.01 + x[i+6])}, U = 0;
        double md = valveFlow(in[0], in[1], in[2], in[3], in[4], in[5], in[6], U);
        for (double v : in) y.push_back(v);
        y.push_back(md); y.push_back(U);
    }
    list("valveFlow", y); y.clear();
    Engine e(muscle(), false);
    for (int d = 0; d < 720; d += 7) { y.push_back(e.volume(d)); y.push_back(e.opening(d, 118, 384)); }
    list("geometry", y);
}

int main(int argc, char** argv) {
    if (argc > 1 && std::string(argv[1]) == "--time") {
        for (int pass = 0; pass < 3; ++pass) {
            const auto t0 = std::chrono::steady_clock::now();
            Engine e(muscle()); Studio st;
            const auto t1 = std::chrono::steady_clock::now();
            long frames = 0; double sum = 0;
            run(e, st, [&](const std::vector<float>& b) { frames += UPDATE; sum += b[0]; });
            const std::chrono::duration<double> build = t1 - t0, play = std::chrono::steady_clock::now() - t1;
            std::printf("start-up %.0f ms, %.1f%% of one core (%g)\n", build.count() * 1e3, 100 * play.count() * RATE / frames, sum);
        }
        return 0;
    }
    const std::string dir = argc > 1 ? argv[1] : ".";
    const int every = argc > 2 ? std::atoi(argv[2]) : 16;
    js = std::fopen((dir + "/engine-sound.json").c_str(), "w");
    FILE* bin = std::fopen((dir + "/engine-sound.bin").c_str(), "wb");
    if (!js || !bin) return 1;
    std::fprintf(js, "{\n  \"every\": %d,\n", every);
    parts();
    for (const EngineSpec& s : {muscle(), options()}) {
        Engine e(s); Studio st; std::vector<float> audio; std::vector<double> state;
        run(e, st, [&](const std::vector<float>& b) {
            for (int i = 0; i < UPDATE; i += every) { audio.push_back(b[2 * i]); audio.push_back(b[2 * i + 1]); }
            for (double v : {e.cyls[0].P, e.cyls[0].T, e.pPlenum, e.headers[0].pipe.outF, e.banks[1].pipes.back().outF, e.rush}) state.push_back(v);
        });
        list(s.bare > 0 ? "optionsGains" : "muscleGains", {e.gEx, e.gIn, e.gMech});
        std::fwrite(audio.data(), 4, audio.size(), bin);
        std::fwrite(state.data(), 8, state.size(), bin);
    }
    std::fprintf(js, "  \"script\": [");
    bool first = true;
    for (const Part& p : SCRIPT) {
        std::fprintf(js, "%s[%g, %g, %g, %g, %d, %d, %d]", first ? "" : ", ", p.sec, p.from, p.to, p.gas, p.cut, p.on, p.mic); first = false;
    }
    std::fprintf(js, "]\n}\n");
    std::fclose(js); std::fclose(bin);
}
