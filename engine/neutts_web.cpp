// The browser's way into libneutts. Every call is queued to one engine thread and answers with an event, so the
// Worker that owns the module never blocks: it can still start threads, serve files and pass on a stop.
#include "neutts.h"

#include <emscripten.h>
#include <emscripten/threading.h>

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

// ---- events to JavaScript, in order, on the module's own thread; it frees what it is given ----

char * dup(const char * s) {
    const size_t n = std::strlen(s) + 1;
    char * p = static_cast<char *>(std::malloc(n));
    if (p) std::memcpy(p, s, n);
    return p;
}

void done(int id, int status, unsigned warnings, double ms) {
    MAIN_THREAD_ASYNC_EM_ASM({ Module.onDone($0, $1, $2, $3, $4); }, id, status,
                             status == NEUTTS_OK ? nullptr : dup(neutts_last_error()), warnings, ms);
}

// ---- the engine thread ----

struct Engine {
    std::mutex mu;
    std::condition_variable cv;
    std::deque<std::function<void()>> jobs;
    neutts_model * model = nullptr;
    neutts_voice * voice = nullptr;
    std::atomic<int> stop_before{0};   // speech with a smaller id stops

    void post(std::function<void()> job) {
        {
            std::lock_guard<std::mutex> lock(mu);
            jobs.push_back(std::move(job));
        }
        cv.notify_one();
    }

    [[noreturn]] void run() {
        for (;;) {
            std::function<void()> job;
            {
                std::unique_lock<std::mutex> lock(mu);
                cv.wait(lock, [&] { return !jobs.empty(); });
                job = std::move(jobs.front());
                jobs.pop_front();
            }
            job();
        }
    }
};

Engine & engine() {
    static Engine * e = [] {
        Engine * made = new Engine;
        std::thread([made] { made->run(); }).detach();
        return made;
    }();
    return *e;
}

struct Speech {
    int id;
};

int on_audio(const float * pcm, size_t n, void * user) {
    const int id = static_cast<Speech *>(user)->id;
    if (id < engine().stop_before.load()) return 0;
    float * copy = static_cast<float *>(std::malloc(n * sizeof(float)));
    if (!copy) return 0;
    std::memcpy(copy, pcm, n * sizeof(float));
    MAIN_THREAD_ASYNC_EM_ASM({ Module.onAudio($0, $1, $2); }, id, copy, n);
    return 1;
}

void on_word(int index, const char * text, double start_s, double end_s, void * user) {
    const int id = static_cast<Speech *>(user)->id;
    MAIN_THREAD_ASYNC_EM_ASM({ Module.onWord($0, $1, $2, $3, $4); }, id, index, dup(text), start_s, end_s);
}

}  // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE void nw_open(int id, const char * backbone, const char * decoder, const char * data, int threads) {
    engine().post([=, b = std::string(backbone), d = std::string(decoder), dir = std::string(data)] {
        const double t = emscripten_get_now();
        neutts_options o = neutts_options_default();
        o.n_threads = threads;
        o.data_dir = dir.c_str();
        o.neural_engine = NEUTTS_NEURAL_ENGINE_OFF;
        o.telemetry = 0;
        const neutts_status s = neutts_model_open(b.c_str(), d.c_str(), &o, &engine().model);
        done(id, s, 0, emscripten_get_now() - t);
    });
}

// Takes over samples, which malloc made.
EMSCRIPTEN_KEEPALIVE void nw_clone(int id, const char * encoder, float * samples, int n, int rate, const char * transcript,
                                   const char * language, const char * out) {
    engine().post([=, e = std::string(encoder), t = std::string(transcript), l = std::string(language), o = std::string(out)] {
        const double t0 = emscripten_get_now();
        uint32_t warnings = 0;
        const neutts_status s = neutts_voice_create_ex(engine().model, e.c_str(), samples, (size_t) n, rate, t.c_str(),
                                                       l.c_str(), o.c_str(), &warnings);
        std::free(samples);
        done(id, s, warnings, emscripten_get_now() - t0);
    });
}

EMSCRIPTEN_KEEPALIVE void nw_voice(int id, const char * path, const char * transcript, const char * language) {
    engine().post([=, p = std::string(path), t = std::string(transcript), l = std::string(language)] {
        const double t0 = emscripten_get_now();
        Engine & e = engine();
        neutts_voice * v = nullptr;
        const neutts_status s = neutts_voice_open(e.model, p.c_str(), t.c_str(), l.c_str(), &v);
        if (s == NEUTTS_OK) {
            neutts_voice_close(e.voice);
            e.voice = v;
        }
        done(id, s, 0, emscripten_get_now() - t0);
    });
}

EMSCRIPTEN_KEEPALIVE void nw_speak(int id, const char * text, const char * language, int seed) {
    engine().post([=, t = std::string(text), l = std::string(language)] {
        const double t0 = emscripten_get_now();
        Engine & e = engine();
        if (id < e.stop_before.load()) return done(id, NEUTTS_OK, 0, 0);
        Speech speech{id};
        const neutts_status s = neutts_synthesize_stream_words(e.model, e.voice, t.c_str(), l.c_str(), (uint64_t) seed,
                                                               on_audio, on_word, &speech, nullptr);
        done(id, s, 0, emscripten_get_now() - t0);
    });
}

// Stops every speech whose id is below this one, at its next piece of audio.
EMSCRIPTEN_KEEPALIVE void nw_stop(int id) { engine().stop_before = id; }

}  // extern "C"

int main() { return 0; }
