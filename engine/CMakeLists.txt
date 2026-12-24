# NeuTTS Mini 1's C++ runtime, compiled to WebAssembly. build.sh runs this with Emscripten.
cmake_minimum_required(VERSION 3.20)
project(neutts_web LANGUAGES C CXX)
set(NEUTTS_WEB_ENVIRONMENT "worker,node" CACHE STRING "where the module runs; node is for test.mjs")

set(NEUTTS_WEB_LINK_OPT "-O3" CACHE STRING "-O1 links in seconds, for development; -O3 takes minutes")
set(NEUTTS_SRC "" CACHE PATH "a clone of github.com/neuphonic/neutts, with its submodule")
if(NOT EXISTS "${NEUTTS_SRC}/runtime/CMakeLists.txt")
    message(FATAL_ERROR "Set NEUTTS_SRC to a clone of https://github.com/neuphonic/neutts")
endif()

# Every object must agree on threads, SIMD and the exception model.
add_compile_options(-pthread -msimd128 -fwasm-exceptions)
add_link_options(-pthread -fwasm-exceptions)

set(NEUTTS_CLI OFF CACHE BOOL "" FORCE)
set(NEUTTS_JAPANESE OFF CACHE BOOL "" FORCE)        # needs a 107 MB dictionary: too much for a phone
set(NEUTTS_CHINESE OFF CACHE BOOL "" FORCE)         # its table is several MB more; off to keep the page light
set(NEUTTS_TELEMETRY_DEFAULT "-1" CACHE STRING "" FORCE)   # never reports usage
set(NEUTTS_TELEMETRY_URL "" CACHE STRING "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)

add_subdirectory("${NEUTTS_SRC}/runtime" neutts EXCLUDE_FROM_ALL)

# icupkg trims ICU's data during the build. It is built with Emscripten too, and runs in Node on the real file system.
if(TARGET neutts_icupkg)
    target_link_options(neutts_icupkg PRIVATE -sNODERAWFS=1 -sEXIT_RUNTIME=1 -sALLOW_MEMORY_GROWTH=1
        -sINITIAL_MEMORY=134217728 -sENVIRONMENT=node,worker)
endif()

# The runtime embeds ICU's data with an assembler directive that WebAssembly doesn't have: #embed does the same.
file(WRITE "${CMAKE_BINARY_DIR}/neutts/icu/data.c"
    "_Alignas(16) const unsigned char icudt78_dat[] = {\n#embed \"${CMAKE_BINARY_DIR}/neutts/icu/icudt78l.dat\"\n};\n")

# Emscripten's C++ library no longer includes <vector> by way of other headers, as the text front-end expects.
foreach(target neutts neutts_norm_base neutts_norm_num2words neutts_norm_frontend neutts_norm_light neutts_norm_english
        neutts_norm_french neutts_norm_german neutts_norm_spanish neutts_norm_portuguese neutts_norm_korean)
    target_compile_options(${target} PRIVATE "SHELL:-include vector")
endforeach()

# The engine's inner loops have fast versions for ARM and for AVX2, which Emscripten turns into WebAssembly SIMD: without
# them it does one number at a time, and is many times slower than real time.
target_compile_options(neutts_engine PRIVATE -mavx2 -mfma -D__F16C__=1
    "SHELL:$<$<COMPILE_LANGUAGE:CXX>:-include \"${CMAKE_CURRENT_SOURCE_DIR}/wasm_compat.h\">")

add_executable(neutts-web neutts_web.cpp)
set_target_properties(neutts-web PROPERTIES CXX_STANDARD 20 SUFFIX ".js")
target_link_libraries(neutts-web PRIVATE neutts)
target_link_options(neutts-web PRIVATE
    ${NEUTTS_WEB_LINK_OPT} -Wl,--gc-sections
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createNeuTTS
    -sENVIRONMENT=${NEUTTS_WEB_ENVIRONMENT}
    -sINITIAL_MEMORY=268435456 -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=1073741824
    -sSTACK_SIZE=2097152 -sDEFAULT_PTHREAD_STACK_SIZE=2097152
    -sPTHREAD_POOL_SIZE=Module.poolSize -sPTHREAD_POOL_SIZE_STRICT=0
    -sFORCE_FILESYSTEM=1 -sINVOKE_RUN=0 -sEXIT_RUNTIME=0
    -sEXPORTED_FUNCTIONS=_malloc,_free,_nw_open,_nw_clone,_nw_voice,_nw_speak,_nw_stop
    # Emscripten's default list, and wasmMemory: engine-worker.js makes the memory, to fit the phone
    -sINCOMING_MODULE_JS_API=ENVIRONMENT,arguments,instantiateWasm,locateFile,monitorRunDependencies,noExitRuntime,noInitialRun,onAbort,onExit,onRuntimeInitialized,postRun,preInit,preRun,print,printErr,setStatus,statusMessage,stderr,stdin,stdout,thisProgram,wasm,wasmMemory
    -sEXPORTED_RUNTIME_METHODS=FS,HEAPF32,HEAPU8,UTF8ToString,stringToNewUTF8
    "SHELL:--embed-file \"${CMAKE_BINARY_DIR}/neutts-data@/data\"")

