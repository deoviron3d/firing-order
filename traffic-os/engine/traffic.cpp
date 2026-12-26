#include <initializer_list>
#include <math.h>
#include <stdint.h>

// Positions are in metres relative to the player. The first four vehicles in
// the shared array are the player and the three racers, followed by traffic.
namespace {
constexpr int lanes = 5;
constexpr int racers = 4;
constexpr int capacity = 14;
constexpr float step = 1.f / 60.f;
constexpr float roadLength = 660.f;
constexpr float maxSpeed = 240.f / 3.6f;

struct Vehicle {
    float lane, lead, speed;
};

struct Driver {
    int target;
    float origin, turn, cooldown, path;
};

struct Opening {
    float front = 200.f, back = 200.f, speed = maxSpeed;
};

Vehicle cars[racers + lanes * capacity];
Driver drivers[racers];
int count, passes, ticks;
double distance;
bool automatic;
float cruiseSpeed, packSpeed;
uint32_t seed;

float jitter() {
    seed = 1664525u * seed + 1013904223u;
    return float(seed >> 8) / 16777216.f - .5f;
}

float clamp(float x, float lo, float hi) {
    return fminf(hi, fmaxf(lo, x));
}

Opening scan(int index, int lane, bool racersOnly = false) {
    Opening gap;
    for (int j = 0; j < (racersOnly ? racers : count); ++j) {
        if (j == index) continue;
        const Vehicle& other = cars[j];
        // Reserve the destination for the duration of a lane change.
        if (fabsf(other.lane - lane) > .56f && (j >= racers || drivers[j].target != lane)) continue;
        float ahead = other.lead - cars[index].lead;
        if (ahead >= 0 && ahead < gap.front) {
            gap.front = ahead;
            gap.speed = other.speed;
        } else if (ahead < 0) {
            gap.back = fminf(gap.back, -ahead);
        }
    }
    return gap;
}

void turn(int index, int target) {
    Driver& driver = drivers[index];
    driver.origin = driver.path;
    driver.turn = 0;
    driver.target = target;
    driver.cooldown = index == 0 ? 2.8f : 2.35f;
}

float clearance(const Opening& gap, float speed) {
    return gap.front - fmaxf(0, speed - gap.speed) * 1.05f;
}

void navigate(int id, float wantedSpeed) {
    Vehicle& car = cars[id];
    Driver& d = drivers[id];
    d.cooldown -= step;
    Opening opening = scan(id, d.target);
    Opening rival = scan(id, d.target, true);
    bool ai = id != 0 || automatic;
    bool boxed = rival.front < 38.f && rival.speed < wantedSpeed;
    bool closing = opening.speed < wantedSpeed && clearance(opening, car.speed) < 15.f;
    bool outside = d.target == 0 || d.target == lanes - 1;
    bool returnInward = id == 0 && d.target != lanes / 2 && d.cooldown < (outside ? 0 : -.8f);
    // Finish a close pass before crossing the divider. Check both the start
    // and the end of the lateral movement against the traffic's relative speed.
    bool canExit = opening.back >= 10 && opening.front > 11 + .35f * fmaxf(0, car.speed - opening.speed);
    if (ai && canExit && d.cooldown <= 0 && (boxed || closing || returnInward)) {
        int choice = d.target;
        float best = boxed || (outside && returnInward) ? -30.f : clearance(opening, wantedSpeed) + 4.f;
        for (int side : {-1, 1}) {
            int lane = d.target + side;
            if (lane < 0 || lane >= lanes) continue;
            if (!boxed && !closing && (lane == 0 || lane == lanes - 1)) continue;
            Opening gap = scan(id, lane);
            Opening racingGap = scan(id, lane, true);
            if (racingGap.front < 30 || racingGap.back < 26 || gap.back < 9) continue;
            if (gap.front < 13 + .6f * fmaxf(0, car.speed - gap.speed)) continue;
            if (!boxed && clearance(gap, car.speed) < 9) continue;
            float score = clearance(gap, wantedSpeed);
            if (id == 0 && (lane == 0 || lane == lanes - 1)) score -= 22;
            if (id == 0 && lane == lanes / 2) score += returnInward ? 34 : 10;
            if (score > best) {
                best = score;
                choice = lane;
                opening = gap;
            }
        }
        if (choice != d.target) {
            turn(id, choice);
            rival = scan(id, choice, true);
        }
    }
    d.turn = fminf(1, d.turn + step * (ai ? 1.65f : 2.6f));
    float ease = d.turn * d.turn * (3.f - 2.f * d.turn);
    d.path = d.origin + ease * (d.target - d.origin);
    car.lane = d.path;

    // Brake behind other racers and reduce speed for close passes in traffic.
    float safe = rival.speed + fmaxf(0, rival.front - 24.f) * 1.1f;
    if (automatic && opening.front < 25 && opening.speed < wantedSpeed) {
        float allowance = id == 0 ? 9 : 22;
        safe = fminf(safe, opening.speed + allowance + .45f * opening.front);
    }
    float desired = fminf(wantedSpeed, safe);
    car.speed += clamp(desired - car.speed, -step * 26, step * 12);
    if (rival.front < 22) car.speed = fminf(car.speed, rival.speed);
}

// If a full lane change isn't possible, civilian traffic keeps right and
// lets the faster driver squeeze past on the left of the same lane.
void makeRoom() {
    for (int i = racers; i < count; ++i) {
        float lane = roundf(cars[i].lane);
        cars[i].lane = lane;
        for (int j = 0; j < racers; ++j) {
            float path = drivers[j].path;
            float offset = fabsf(lane - path);
            if (offset >= .55f) continue;
            float separation = fabsf(cars[i].lead - cars[j].lead);
            float proximity = clamp((24.f - separation) / 15.f, 0, 1);
            float slide = proximity * proximity * (3.f - 2.f * proximity) * (1.f - offset / .55f);
            cars[i].lane = fmaxf(cars[i].lane, lane + .24f * slide);
            cars[j].lane = fminf(cars[j].lane, path - (lane == 0 ? .16f : .30f) * slide);
        }
    }
}
} // namespace

extern "C" {
Vehicle* vehicles() { return cars; }
int vehicleCount() { return count; }
int overtakes() { return passes; }
double metres() { return distance; }
int playerLane() { return drivers[0].target; }

void reset(int density, uint32_t randomSeed) {
    seed = randomSeed;
    ticks = passes = 0;
    distance = 0;
    automatic = true;
    cruiseSpeed = packSpeed = 41;
    cars[0] = {2, 0, 41};
    cars[1] = {1, 114, 40};
    cars[2] = {4, 45, 36};
    cars[3] = {0, -44, 44};
    for (int i = 0; i < racers; ++i) {
        drivers[i] = {int(cars[i].lane), cars[i].lane, 1, 0, cars[i].lane};
    }

    const float offsets[lanes] = {-44, 114, 0, 26, 45};
    const float laneSpeeds[lanes] = {23, 27, 25, 20, 24};
    int perLane = density == 0 ? 6 : (density == 1 ? 10 : capacity);
    count = racers;
    for (int lane = 0; lane < lanes; ++lane) {
        float spacing = roadLength / perLane;
        for (int i = 0; i < perLane; ++i) {
            float carPosition = (i - perLane / 2 + .64f + .45f * jitter()) * spacing;
            float lead = offsets[lane] + carPosition;
            if (lead > roadLength / 2) lead -= roadLength;
            if (lead < -roadLength / 2) lead += roadLength;
            cars[count++] = {float(lane), lead, laneSpeeds[lane]};
        }
    }
    makeRoom();
}

void setAutopilot(int enabled) {
    if (automatic && !enabled) cruiseSpeed = cars[0].speed;
    if (!automatic && enabled) {
        for (int i = 1; i < racers; ++i) {
            cars[i].lead = clamp(cars[i].lead, -118.f - i * 24, 194.f + i * 24);
        }
    }
    automatic = enabled;
}

int steer(int direction) {
    int lane = drivers[0].target + direction;
    if (lane < 0 || lane >= lanes) return 0;
    Opening gap = scan(0, lane);
    Opening rival = scan(0, lane, true);
    if (gap.front < 8 || gap.back < 7 || rival.front < 24 || rival.back < 24) return -1;
    turn(0, lane);
    return 1;
}

void advance(int throttle) {
    float t = ++ticks * step;
    if (automatic) {
        cruiseSpeed = 43 + 5.3f * sinf(.61f * t) + 3.4f * sinf(1.86f * t) + 2.2f * sinf(3.2f * t);
    } else {
        cruiseSpeed = clamp(cruiseSpeed + step * throttle * (throttle > 0 ? 11 : 17), 0, maxSpeed);
    }
    navigate(0, cruiseSpeed);

    // Alternate attacks and drafting. In manual mode the rivals race at their
    // own pace but speed up or ease off when the pack gets too spread out.
    packSpeed += (cars[0].speed - packSpeed) * step * .8f;
    for (int i = 1; i < racers; ++i) {
        float phase = t * .127f + .14f + (i - 1) * 2.0944f;
        float target = 40 - 8 * sinf(phase);
        if (automatic) {
            float delta = 34 + 82 * cosf(phase) - cars[i].lead;
            target = packSpeed - 7 * sinf(phase) + delta * .48f;
        } else {
            float pace = cars[0].speed - cars[i].lead * .5f;
            target = clamp(target, pace - i * 8, pace + 32 + i * 10);
        }
        navigate(i, clamp(target, 18, automatic ? 63 : maxSpeed));
    }

    distance += cars[0].speed * step;
    for (int i = 1; i < count; ++i) {
        Vehicle& car = cars[i];
        float before = car.lead;
        car.lead += (car.speed - cars[0].speed) * step;
        if (i < racers) continue;
        if (before > 0 && car.lead <= 0) ++passes;
        if (car.lead < -roadLength / 2) car.lead += roadLength;
        if (car.lead > roadLength / 2) car.lead -= roadLength;
    }
    makeRoom();
}
}