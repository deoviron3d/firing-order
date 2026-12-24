cmake_minimum_required(VERSION 3.15)
project(firing-order VERSION 1.2.0 LANGUAGES CXX)

# The simulation needs optimisation to keep up with live audio.
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# Let the Windows program run without the Visual C++ runtime installed.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

add_executable(firing-order firing-order.cpp)
target_compile_features(firing-order PRIVATE cxx_std_17)
set_target_properties(firing-order PROPERTIES CXX_EXTENSIONS OFF)

if(MSVC)
  target_compile_options(firing-order PRIVATE /utf-8 /EHsc /W3)
  target_compile_definitions(firing-order PRIVATE _CRT_SECURE_NO_WARNINGS)
else()
  target_compile_options(firing-order PRIVATE -Wall -Wextra)
endif()

if(WIN32)
  target_link_libraries(firing-order PRIVATE winmm user32)
  if(MINGW)
    target_link_options(firing-order PRIVATE -static)
  endif()
elseif(APPLE)
  target_link_libraries(firing-order PRIVATE "-framework AudioToolbox")
else()
  find_package(Threads REQUIRED)
  target_link_libraries(firing-order PRIVATE Threads::Threads ${CMAKE_DL_LIBS})
endif()

enable_testing()
add_test(NAME all_engines COMMAND firing-order --test)
