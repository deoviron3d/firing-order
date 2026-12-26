#pragma once
#include <cstddef>

// Stock specifications are explicit; modified builds below are clearly separate.
// Gearbox strings are ratios in forward-gear order. Empty gearbox means a stock
// equivalent from the same family (documented in web/README.md).
enum CarShape { I4, I6, V6, V8, FlatV8, V10, V12, Boxer4, Boxer6, Rotary2, Rotary3, Rotary4, I5, GmV8, FordV8, BmwV8, AmgV8, HemiV8, OddV10, I3 };
enum CarCategory { CarJdm, CarUs, CarEuro, CarSleeper, CarDiesel, CarAus, CarDrift, CarTrack, CarRally, CarDrag, CarScreamer, CarSwap };
enum CarGear { CarManual, CarAuto, CarDct, CarSequential };
enum CarInduction { CarNA, CarTurbo, CarRoots, CarCentrifugal };
struct StockCar {
    const char *name, *code; int shape, category;
    double litres, bore, stroke, compression, idle, red, hp, hpR, tq, tqR;
    const char *firing, *gearbox, *ratios; double final, tire, mass, grip;
    int drive, gearboxType, induction; double boost, spool; const char *note, *source;
    double cdA = 0;                              // drag area, m^2 (0 = from the engine it is based on)
    double work = 1;                             // measured trim to reach the published power
};
struct TunedCar {
    const char *name; int base, category, tier; double hp, tq, boost, mass, grip, pipe, diameter, shift, spool, two, als, final, tire;
    int drive, limit, fuel, tires, gearboxType; const char *ratios, *gearbox, *fuelName, *tireName, *exhaust, *limiter, *note;
    double work = 1;
};

#define M6 "2.66,1.78,1.30,1.00,0.74,0.50"
#define T56 M6
#define ZF8 "4.71,3.14,2.10,1.67,1.29,1.00,0.84,0.67"
#define ZF8B "5.00,3.20,2.143,1.720,1.313,1.000,0.823,0.640"
#define GM8 "4.56,2.97,2.08,1.69,1.27,1.00,0.85,0.65"
#define GM10 "4.70,2.99,2.15,1.80,1.52,1.28,1.00,0.85,0.69,0.64"
#define PDK7 "3.91,2.29,1.58,1.18,0.94,0.79,0.62"
#define BMW6 "4.227,2.528,1.669,1.226,1.000,0.828"
#define HONDA6 "3.266,2.130,1.517,1.147,0.921,0.738"
#define NISSAN5 "3.321,1.902,1.308,1.000,0.759"
#define R326 "3.214,1.925,1.302,1.000,0.752"
#define R346 "3.827,2.360,1.685,1.312,1.000,0.793"
#define MAZDA5 "3.483,2.015,1.391,1.000,0.719"
#define S155 "3.626,2.200,1.541,1.213,1.000,0.767"
#define R8DCT "3.133,2.588,1.880,1.140,0.898,0.884,0.653"
#define LDF "3.13,2.59,1.96,1.24,0.98,0.98,0.84"
#define AUDI6 "3.500,1.889,1.231,0.967,0.806,0.684"
#define FERRARI7 "3.08,2.18,1.63,1.29,1.03,0.84,0.69"
#define BMWDCT "4.806,2.593,1.701,1.277,1.000,0.844,0.671"
#define FORD10 "4.615,2.919,2.148,1.769,1.519,1.275,1.000,0.851,0.687,0.632"
#define GM4 "3.06,1.63,1.00,0.70"
#define NISSAN7 "3.794,2.324,1.624,1.271,1.000,0.794"
#define MCLAREN7 "3.982,2.612,1.905,1.479,1.160,0.906,0.686"

static const StockCar stockCars[] = {
    {"Silvia S13 SR20DET", "SR20DET S13", I4, CarJdm, 1.998,86,86,8.5,750,7200,205,6000,275,4000, "1-3-4-2","FS5W71C 5MT",NISSAN5,4.083,1.96,1170,.78,0,CarManual,CarTurbo,.48,.85,"Redtop; T25; RWD", "Nissan Silvia / SR20; Eat Sleep Boost gearbox"},
    {"Silvia S14 SR20DET", "SR20DET S14", I4, CarJdm, 1.998,86,86,8.5,750,7200,220,6000,275,4800, "1-3-4-2","FS5W71C 5MT","3.321,1.902,1.308,1.000,0.838",4.083,1.99,1250,.80,0,CarManual,CarTurbo,.48,.78,"Blacktop VCT; T28; RWD", "Nissan SR20; Eat Sleep Boost gearbox"},
    {"Silvia S15 SR20DET", "SR20DET S15", I4, CarJdm, 1.998,86,86,8.5,750,7200,250,6400,275,4800, "1-3-4-2","S15 6MT",S155,3.692,1.98,1240,.82,0,CarManual,CarTurbo,.48,.75,"Spec-R; T28 ball-bearing", "Nissan global press kit 19990119-e_presskit"},
    {"180SX SR20DET", "SR20DET RPS13", I4, CarJdm, 1.998,86,86,8.5,750,7200,205,6000,275,4000, "1-3-4-2","FS5W71C 5MT",NISSAN5,4.083,1.96,1190,.77,0,CarManual,CarTurbo,.48,.9,"Type X redtop; T25", "Nissan SR20; Eat Sleep Boost gearbox"},
    {"Skyline R32 GT-R", "RB26DETT R32", I6, CarJdm, 2.568,86,73.7,8.5,800,8000,280,6800,353,4400, "1-5-3-6-2-4","FS5R30A 5MT",R326,4.111,2.04,1430,1.02,2,CarManual,CarTurbo,.75,.9,"Parallel ceramic turbos; ATTESA E-TS", "Skyline GTR USA ratios; Nissan RB26"},
    {"Skyline R33 GT-R", "RB26DETT R33", I6, CarJdm, 2.568,86,73.7,8.5,800,8000,280,6800,368,4400, "1-5-3-6-2-4","FS5R30A 5MT",R326,4.111,2.04,1540,1.04,2,CarManual,CarTurbo,.75,.88,"Parallel turbos; ATTESA E-TS Pro", "Skyline GTR USA ratios; Nissan RB26"},
    {"Skyline R34 GT-R", "RB26DETT R34", I6, CarJdm, 2.568,86,73.7,8.5,800,8000,280,6800,392,4400, "1-5-3-6-2-4","Getrag 6MT",R346,3.545,2.04,1560,1.08,2,CarManual,CarTurbo,.75,.85,"Parallel turbos; ATTESA E-TS Pro", "Skyline GTR USA ratios; Nissan RB26"},
    {"300ZX Z32 TT", "VG30DETT", V6, CarJdm, 2.960,87,83,8.5,750,7000,300,6400,384,3600, "1-2-3-4-5-6","RS5R30A 5MT",R326,3.692,2.00,1500,.85,0,CarManual,CarTurbo,.8,.9,"Parallel twins; intercoolers", "Nissan Z32 / engine specs"},
    {"350Z VQ35DE", "VQ35DE", V6, CarJdm, 3.498,95.5,81.4,10.3,750,7000,287,6200,371,4800, "1-2-3-4-5-6","CD009 6MT",NISSAN7,3.538,2.02,1480,.88,0,CarManual,CarNA,0,0,"VQ; variable intake; DE", "Nissan 350Z / VQ35"},
    {"370Z VQ37VHR", "VQ37VHR", V6, CarJdm, 3.696,95.5,86,11.0,750,7500,332,7000,366,5200, "1-2-3-4-5-6","FS6R31A 6MT","3.794,2.324,1.624,1.271,1.000,0.794",3.692,2.04,1495,.90,0,CarManual,CarNA,0,0,"VVEL; high-lift intake", "Nissan 370Z specifications"},
    {"AE86 4A-GE", "4A-GE 16V", I4, CarJdm, 1.587,81,77,9.4,850,7600,128,6600,149,5200, "1-3-4-2","T50 5MT","3.587,2.022,1.384,1.000,0.861",4.300,1.83,950,.70,0,CarManual,CarNA,0,0,"Bigport; 16 valves; RWD", "Toyota AE86 / 4A-GE"},
    {"MR2 SW20 Turbo", "3S-GTE Gen2", I4, CarJdm, 1.998,86,86,8.5,800,7500,245,6000,304,4000, "1-3-4-2","E153 5MT","3.230,1.913,1.258,0.918,0.731",4.285,2.00,1280,.87,0,CarManual,CarTurbo,.8,.85,"JDM revision 3; CT20B", "Toyota MR2; GT-Four gearbox chart"},
    {"Celica GT-Four ST205", "3S-GTE Gen3", I4, CarJdm, 1.998,86,86,8.5,800,7500,255,6000,304,4000, "1-3-4-2","E154F 5MT","3.384,1.913,1.258,0.918,0.731",4.285,2.04,1390,1.02,2,CarManual,CarTurbo,.95,.85,"JDM ST205; CT20B; AWD", "Toyota ST205; GT-Four gearbox chart"},
    {"Chaser JZX100 1JZ", "1JZ-GTE VVT-i", I6, CarJdm, 2.492,86,71.5,8.5,750,7500,280,6200,379,2400, "1-5-3-6-2-4","R154 5MT","3.251,1.955,1.310,1.000,0.753",3.900,2.00,1480,.82,0,CarManual,CarTurbo,.8,.8,"Tourer V; parallel twins; VVT-i", "Toyota JZ / Chaser JZX100"},
    {"Aristo 2JZ V300", "2JZ-GTE VVT-i", I6, CarJdm, 2.997,86,86,8.5,750,7200,280,5600,451,3600, "1-5-3-6-2-4","A340E 4AT","2.804,1.531,1.000,0.705",3.769,2.08,1650,.80,0,CarAuto,CarTurbo,.8,1.0,"JZS161; sequential twins", "Toyota JZ / Aristo"},
    {"NSX C30A NA1", "C30A", V6, CarJdm, 2.977,90,78,10.2,850,8000,270,7300,285,6500, "1-4-2-5-3-6","NSX 5MT","3.071,1.727,1.230,0.967,0.771",4.060,2.02,1370,.96,0,CarManual,CarNA,0,0,"90-degree V6; even 120-degree crank", "Honda C engine / NSX"},
    {"NSX C32B NA2", "C32B", V6, CarJdm, 3.179,93,78,10.2,850,8000,290,7100,304,5500, "1-4-2-5-3-6","NSX 6MT","3.066,1.956,1.428,1.125,0.914,0.717",4.062,2.02,1370,.98,0,CarManual,CarNA,0,0,"Six-speed; titanium rods", "Honda C engine / NSX"},
    {"S2000 AP1 F20C", "F20C", I4, CarJdm, 1.997,87,84,11.0,850,9000,240,8300,208,7500, "1-3-4-2","S2000 6MT","3.133,2.045,1.481,1.161,0.943,0.763",4.100,1.99,1250,.84,0,CarManual,CarNA,0,0,"US AP1; VTEC; 9000 rpm", "Honda S2000 / F20C"},
    {"Integra DC2 Type R", "B18C5", I4, CarJdm, 1.797,81,87.2,10.6,800,8500,195,8000,176,7500, "1-3-4-2","Integra 5MT","3.230,2.105,1.458,1.107,0.848",4.400,1.87,1080,.78,1,CarManual,CarNA,0,0,"US Type R; hand-polished ports", "Honda Integra Type R"},
    {"Integra DC5 Type R", "K20A DC5", I4, CarJdm, 1.998,86,86,11.5,750,8600,220,8000,206,7000, "1-3-4-2","Y2M3 6MT","3.266,2.130,1.517,1.212,0.972,0.780",4.764,1.95,1180,.78,1,CarManual,CarNA,0,0,"JDM K20A; i-VTEC", "Honda K20 / DC5"},
    {"Civic EK9 Type R", "B16B", I4, CarJdm, 1.595,81,77.4,10.8,800,8500,185,8200,160,7500, "1-3-4-2","S4C 5MT","3.230,2.105,1.458,1.107,0.848",4.400,1.87,1040,.78,1,CarManual,CarNA,0,0,"JDM Type R; B16B", "Honda JDM / EK9"},
    {"Civic EP3 Type R", "K20A2 EP3", I4, CarJdm, 1.998,86,86,11.0,750,8200,200,7400,193,6000, "1-3-4-2","N3E 6MT",HONDA6,4.389,1.94,1190,.78,1,CarManual,CarNA,0,0,"European K20A2", "Honda EP3 / K20A2"},
    {"Civic FD2 Type R", "K20A FD2", I4, CarJdm, 1.998,86,86,11.7,750,8600,225,8000,215,6100, "1-3-4-2","FD2 6MT","3.267,2.130,1.517,1.147,0.921,0.738",5.062,2.02,1260,.82,1,CarManual,CarNA,0,0,"JDM FD2; close-ratio 6MT", "Honda FD2 Type R"},
    {"Prelude H22 Type S", "H22A", I4, CarJdm, 2.157,87,90.7,11.0,800,7800,220,7200,221,6500, "1-3-4-2","H22 5MT","3.307,1.950,1.360,1.034,0.787",4.266,1.98,1300,.78,1,CarManual,CarNA,0,0,"JDM BB6; H22A VTEC", "Honda Prelude / H22"},
    {"Eclipse DSM GSX", "4G63T DSM", I4, CarJdm, 1.997,85,88,8.5,750,7200,210,6000,290,3000, "1-3-4-2","W5M33 5MT","3.083,1.684,1.115,0.833,0.666",4.929,1.99,1370,.98,2,CarManual,CarTurbo,.8,.9,"2G GSX; AWD", "Mitsubishi DSM / 4G63"},
    {"3000GT VR4", "6G72TT", V6, CarJdm, 2.972,91.1,76,8.5,750,7500,320,6000,427,2500, "1-2-3-4-5-6","Getrag 6MT","3.090,1.833,1.217,0.888,0.711,0.580",3.736,2.02,1690,1.02,2,CarManual,CarTurbo,.9,1.0,"Twin TD04; 1994–99 AWD", "Mitsubishi 3000GT VR4"},
    {"Impreza GC8 STI", "EJ20 STI", Boxer4, CarJdm, 1.994,92,75,8.0,800,8000,280,6500,363,4000, "1-3-2-4","TY754 5MT","3.545,1.947,1.366,0.972,0.738",3.900,1.96,1270,1.02,2,CarManual,CarTurbo,1.0,.8,"Version VI; unequal headers", "Subaru EJ20 / GC8"},
    {"Impreza GDB STI", "EJ207", Boxer4, CarJdm, 1.994,92,75,8.0,800,8000,280,6400,392,4000, "1-3-2-4","TY856 6MT","3.636,2.375,1.761,1.346,0.971,0.756",3.900,2.04,1490,1.04,2,CarManual,CarTurbo,1.0,.8,"JDM EJ207; twin-scroll", "Subaru EJ207 / GDB"},
    {"STI EJ257", "EJ257", Boxer4, CarJdm, 2.457,99.5,79,8.2,750,7000,300,6000,407,4000, "1-3-2-4","TY856 6MT","3.636,2.375,1.761,1.346,0.971,0.756",3.900,2.04,1510,1.04,2,CarManual,CarTurbo,.95,.8,"US EJ257; unequal headers", "Subaru EJ257 / STI"},
    {"RX-7 FC Turbo II", "13B-T FC", Rotary2, CarJdm, 1.308,0,0,8.5,950,7500,200,6500,264,3500, "1-2 (rotary)","FC 5MT",MAZDA5,4.100,1.94,1290,.82,0,CarManual,CarTurbo,.7,.95,"Series 5; single turbo", "Mazda RX-7 / Mazdatrix ratios"},
    {"RX-7 FD 13B-REW", "13B-REW", Rotary2, CarJdm, 1.308,0,0,9.0,950,8500,255,6500,294,5000, "1-2 (rotary)","FD 5MT",MAZDA5,4.100,2.02,1280,.84,0,CarManual,CarTurbo,.7,1.1,"Sequential twins; US FD", "Mazda RX-7 / Mazdatrix ratios"},
    {"RX-8 Renesis", "13B-MSP", Rotary2, CarJdm, 1.308,0,0,10.0,850,9000,232,8500,216,5500, "1-2 (rotary)","RX-8 6MT","3.760,2.269,1.645,1.187,1.000,0.843",4.444,2.02,1370,.86,0,CarManual,CarNA,0,0,"Renesis; side exhaust ports", "Mazda RX-8 / Mazdatrix ratios"},
    {"Miata NA 1.8", "BP-ZE NA", I4, CarJdm, 1.839,83,85,9.0,850,7200,128,6500,149,5000, "1-3-4-2","M5MX-R 5MT","3.136,1.888,1.330,1.000,0.814",4.100,1.80,1050,.82,0,CarManual,CarNA,0,0,"1994–97 1.8; 4.10/4.30 by year", "Mazda Miata / Performance Delta ratios"},
    {"Miata NB 1.8", "BP-4W NB", I4, CarJdm, 1.839,83,85,10.0,850,7200,142,7000,167,5000, "1-3-4-2","NB 6MT","3.760,2.269,1.645,1.257,1.000,0.843",3.909,1.84,1090,.84,0,CarManual,CarNA,0,0,"VVT; 6MT", "Mazda Miata / Performance Delta ratios"},
    {"Miata NC 2.0", "MZR LF-VE", I4, CarJdm, 1.999,87.5,83.1,10.8,750,7500,170,6700,190,5000, "1-3-4-2","NC 6MT","3.815,2.260,1.640,1.177,1.000,0.832",4.100,1.95,1110,.85,0,CarManual,CarNA,0,0,"2006–08 US 2.0", "Mazda Miata / Performance Delta ratios"},
    {"Miata ND 2.0", "Skyactiv-G PE-VPS", I4, CarJdm, 1.998,83.5,91.2,13.0,750,7500,181,7000,205,4000, "1-3-4-2","ND 6MT","5.087,2.991,2.035,1.594,1.286,1.000",2.866,1.95,1050,.87,0,CarManual,CarNA,0,0,"2019+ 2.0; 6MT", "Mazda Miata / Performance Delta ratios"},
    {"Cosmo 20B-REW", "20B-REW", Rotary3, CarJdm, 1.962,0,0,9.0,950,8000,280,6500,402,3000, "1-2-3 (rotary)","Cosmo 4AT","2.800,1.540,1.000,0.705",3.909,2.04,1600,.84,0,CarAuto,CarTurbo,.7,1.3,"JC Eunos Cosmo; sequential twins", "Mazda Cosmo / 20B"},
    {"Foxbody 5.0", "Windsor 5.0", FordV8, CarUs, 4.942,101.6,76.2,9.0,700,6250,225,4200,407,3000, "1-3-7-2-6-5-4-8","T5 5MT","3.35,1.93,1.29,1.00,0.68",3.080,1.97,1370,.78,0,CarManual,CarNA,0,0,"1993 GT; 5.0 HO", "Ford Mustang / Foxbody"},
    {"SN95 Cobra 4.6", "4.6 DOHC", FordV8, CarUs, 4.601,90.2,90,9.85,750,7000,305,5800,407,4800, "1-3-7-2-6-5-4-8","T45 5MT","3.37,1.99,1.33,1.00,0.68",3.270,2.02,1480,.84,0,CarManual,CarNA,0,0,"1996–98 SVT Cobra", "American Muscle SN95 Cobra"},
    {"Terminator Cobra", "4.6 SC Terminator", FordV8, CarUs, 4.601,90.2,90,8.5,750,6500,390,6000,529,3500, "1-3-7-2-6-5-4-8","T56 6MT","2.66,1.78,1.30,1.00,0.80,0.63",3.550,2.04,1690,.88,0,CarManual,CarRoots,.55,.8,"Eaton M112; 8 psi", "American Muscle / TopSpeed Terminator"},
    {"GT500 S197 Trinity", "Trinity 5.8", FordV8, CarUs, 5.812,93.5,105.8,9.0,700,6250,662,6250,855,4000, "1-3-7-2-6-5-4-8","TR6060 6MT","2.66,1.82,1.30,1.00,0.77,0.50",3.310,2.08,1760,.92,0,CarManual,CarRoots,.95,.8,"2013–14 GT500; TVS", "Ford GT500 S197"},
    {"GT500 S550 Predator", "Predator 5.2", V8, CarUs, 5.163,94,93,9.5,700,7500,760,7300,847,5000, "1-5-4-8-6-3-7-2","TR-9070 7DCT","3.14,2.05,1.43,1.10,0.86,0.68,0.56",3.730,2.12,1870,.96,0,CarDct,CarRoots,1.1,.8,"2020 GT500; cross-plane; 2.65L TVS", "Ford GT500 S550"},
    {"Camaro IROC 5.7", "L98 5.7", GmV8, CarUs, 5.733,101.6,88.4,9.5,700,5500,230,4400,447,3200, "1-8-4-3-6-5-7-2","T5 5MT","2.95,1.94,1.34,1.00,0.63",3.420,1.99,1480,.78,0,CarManual,CarNA,0,0,"1989 IROC; TPI L98", "Chevrolet Camaro IROC / L98"},
    {"Camaro SS LT1", "LT1 Gen V", GmV8, CarUs, 6.162,103.25,92,11.5,700,6500,455,6000,617,4400, "1-8-7-2-6-5-4-3","TR6060 6MT",M6,3.730,2.08,1670,.92,0,CarManual,CarNA,0,0,"2016+ SS; 6MT", "Chevrolet Camaro SS"},
    {"Camaro ZL1 LT4 Stock", "LT4 Camaro", GmV8, CarUs, 6.162,103.25,92,10.0,700,6500,650,6400,881,3600, "1-8-7-2-6-5-4-3","10L90 10AT",GM10,2.850,2.14,1770,1.00,0,CarAuto,CarRoots,.95,.8,"2017+ ZL1; 10L90", "Chevrolet Camaro / C7 LT4"},
    {"Corvette C5 Z06", "LS6", GmV8, CarUs, 5.665,99,92,10.5,700,6500,405,6000,542,4800, "1-8-7-2-6-5-4-3","M12 6MT","2.97,2.07,1.43,1.00,0.84,0.56",3.420,2.10,1410,.98,0,CarManual,CarNA,0,0,"2002–04 C5 Z06", "Chevrolet Corvette C5 Z06"},
    {"Corvette C6 Z06", "LS7", GmV8, CarUs, 7.011,104.8,101.6,11.0,700,7100,505,6300,637,4800, "1-8-7-2-6-5-4-3","M12 6MT","2.66,1.78,1.30,1.00,0.74,0.50",3.420,2.10,1420,1.00,0,CarManual,CarNA,0,0,"Dry sump; 7.0L", "Corvette Forum / C6 Z06"},
    {"Corvette C6 ZR1", "LS9", GmV8, CarUs, 6.162,103.25,92,9.1,700,6500,638,6500,819,3800, "1-8-7-2-6-5-4-3","TR6060 6MT","2.29,1.61,1.21,1.00,0.82,0.68",3.420,2.10,1520,1.02,0,CarManual,CarRoots,1.0,.8,"Eaton TVS 2.3L", "Tremec TR6060 / Corvette ZR1"},
    {"Corvette C7 Z06", "LT4 Corvette", GmV8, CarUs, 6.162,103.25,92,10.0,700,6500,650,6400,881,3600, "1-8-7-2-6-5-4-3","8L90 8AT",GM8,2.410,2.10,1590,1.04,0,CarAuto,CarRoots,.95,.8,"2015+ Z06; 8L90", "Ross Downing C7 Z06"},
    {"Corvette C7 ZR1", "LT5", GmV8, CarUs, 6.162,103.25,92,10.0,700,6500,755,6300,969,4400, "1-8-7-2-6-5-4-3","8L90 8AT",GM8,2.410,2.10,1620,1.08,0,CarAuto,CarRoots,1.2,.8,"2019 ZR1; 2.65L TVS", "Chevrolet C7 ZR1"},
    {"Corvette C8 Z06", "LT6", FlatV8, CarUs, 5.463,104.25,80,12.5,850,8600,670,8400,624,6300, "1-4-3-8-7-6-5-2","TR-9080 8DCT","2.91,1.76,1.22,0.88,0.65,0.51,0.40,0.33",5.560,2.12,1560,1.10,0,CarDct,CarNA,0,0,"Flat-plane; 8600 rpm", "Chevrolet C8 Z06"},
    {"Challenger Hellcat", "HEMI Hellcat", HemiV8, CarUs, 6.166,103.9,90.9,9.5,650,6500,717,6000,889,4000, "1-8-4-3-6-5-7-2","8HP90 8AT",ZF8,2.620,2.10,2027,.88,0,CarAuto,CarRoots,.8,.8,"2019+; 2.4L supercharger", "Dodge / Challenger Hellcat"},
    {"Charger Hellcat", "HEMI Charger", HemiV8, CarUs, 6.166,103.9,90.9,9.5,650,6500,717,6000,889,4000, "1-8-4-3-6-5-7-2","8HP90 8AT",ZF8,2.620,2.10,2070,.90,0,CarAuto,CarRoots,.8,.8,"2019+ Charger", "Dodge / Charger Hellcat"},
    {"Challenger Redeye", "HEMI Redeye", HemiV8, CarUs, 6.166,103.9,90.9,9.5,650,6500,797,6300,959,4500, "1-8-4-3-6-5-7-2","8HP90 8AT",ZF8,2.620,2.10,2020,.92,0,CarAuto,CarRoots,1.0,.8,"2.7L supercharger", "Dodge / Redeye"},
    {"Charger Redeye", "HEMI Charger RE", HemiV8, CarUs, 6.166,103.9,90.9,9.5,650,6500,797,6300,959,4500, "1-8-4-3-6-5-7-2","8HP90 8AT",ZF8,2.620,2.10,2090,.92,0,CarAuto,CarRoots,1.0,.8,"2.7L supercharger", "Dodge / Charger Redeye"},
    {"Demon 170", "HEMI Demon 170", HemiV8, CarUs, 6.166,103.9,90.9,9.5,650,6800,1025,6500,1281,4200, "1-8-4-3-6-5-7-2","8HP90 8AT",ZF8,3.090,2.28,1940,1.18,0,CarAuto,CarRoots,1.47,.8,"E85; 3.0L blower; transbrake", "Dodge Demon 170 official"},
    {"Viper ACR", "V10 ACR", V10, CarUs, 8.382,103,100.6,10.2,750,6500,645,6150,813,5000, "1-10-9-4-3-6-5-8-7-2","TR6060 6MT","2.26,1.58,1.19,1.00,0.77,0.63",3.550,2.14,1530,1.10,0,CarManual,CarNA,0,0,"Gen V; 8.4L; 2016 ACR", "Dodge Viper / Tremec"},
    {"Ram TRX", "HEMI TRX", HemiV8, CarUs, 6.166,103.9,90.9,9.5,650,6500,702,6100,922,4800, "1-8-4-3-6-5-7-2","8HP95 8AT",ZF8,3.550,2.72,2900,1.02,2,CarAuto,CarRoots,.8,.8,"AWD; 35-inch tires", "Ram TRX"},
    {"F-150 Raptor", "EcoBoost 3.5", V6, CarUs, 3.497,92.5,86.7,10.5,750,6000,450,5850,691,3500, "1-4-2-5-3-6","10R80 10AT",FORD10,4.100,2.72,2550,.98,2,CarAuto,CarTurbo,.9,.8,"2019+ Gen2; twin turbos", "Ford F-150 Raptor"},
    {"Grand National GNX", "LC2 GNX", V6, CarUs, 3.791,96.5,86.4,8.0,750,5500,276,4400,488,2400, "1-6-5-4-3-2","TH200-4R 4AT","2.74,1.57,1.00,0.67",3.420,1.98,1600,.82,0,CarAuto,CarTurbo,.8,1.1,"1987 GNX; Garrett T3", "Buick GNX"},
    {"Trans Am WS6", "LS1 WS6", GmV8, CarUs, 5.665,99,92,10.1,700,6500,325,5200,475,4000, "1-8-7-2-6-5-4-3","T56 6MT",M6,3.420,2.02,1510,.88,0,CarManual,CarNA,0,0,"2001–02 WS6; Ram Air", "Pontiac Trans Am WS6"},
    {"Cadillac CTS-V LSA", "LSA", GmV8, CarUs, 6.162,103.25,92,9.1,700,6500,556,6100,747,3800, "1-8-7-2-6-5-4-3","TR6060 6MT","2.66,1.78,1.30,1.00,0.80,0.63",3.730,2.10,1900,.96,0,CarManual,CarRoots,.65,.8,"2009–15 CTS-V; Eaton", "Cadillac CTS-V / Tremec"},
    {"Cadillac ATS-V", "LF4", V6, CarUs, 3.564,86,102,9.8,750,6500,464,5850,603,3500, "1-6-5-4-3-2","TR6060 6MT","2.66,1.78,1.30,1.00,0.79,0.63",3.610,2.04,1700,.96,0,CarManual,CarTurbo,.8,.8,"Twin turbo LF4", "Cadillac ATS-V / Tremec"},
    {"BMW E30 M3", "S14B23", I4, CarEuro, 2.302,93.4,84,10.5,850,7250,195,6750,230,4750, "1-3-4-2","Getrag 265 5MT","3.72,2.40,1.77,1.26,1.00",3.250,1.94,1200,.85,0,CarManual,CarNA,0,0,"European S14; ITBs", "BMW / E30 M3 ratios"},
    {"BMW E36 M3", "S50B30", I6, CarEuro, 2.990,86,85.8,10.8,850,7000,286,7000,320,3600, "1-5-3-6-2-4","S6S420G 6MT",BMW6,3.230,2.00,1460,.90,0,CarManual,CarNA,0,0,"European S50B30", "BMW / Getrag 420G"},
    {"BMW E46 M3", "S54B32", I6, CarEuro, 3.246,87,91,11.5,850,8000,333,7900,355,4900, "1-5-3-6-2-4","S6S420G 6MT",BMW6,3.620,2.04,1420,.95,0,CarManual,CarNA,0,0,"ITBs; dual VANOS", "BMW / Getrag 420G"},
    {"BMW E92 M3", "S65B40", BmwV8, CarEuro, 3.999,92,75.2,12.0,900,8400,414,8300,400,3900, "1-5-4-8-7-2-6-3","GS6-53BZ 6MT","4.055,2.396,1.582,1.192,1.000,0.872",3.850,2.08,1580,.98,0,CarManual,CarNA,0,0,"S65; 90-degree cross-plane", "BMW E92 M3 service training"},
    {"BMW M2 F87", "N55B30", I6, CarEuro, 2.979,84,89.6,10.2,750,7000,365,6500,465,1450, "1-5-3-6-2-4","GS6-45BZ 6MT","4.110,2.320,1.540,1.180,1.000,0.850",3.460,2.02,1495,.95,0,CarManual,CarTurbo,.8,.8,"F87 M2; single twin-scroll", "BMW M2 F87"},
    {"BMW M4 F82", "S55B30", I6, CarEuro, 2.979,84,89.6,10.2,750,7600,425,5500,550,1850, "1-5-3-6-2-4","M-DKG 7DCT",BMWDCT,3.462,2.08,1540,.98,0,CarDct,CarTurbo,.95,.8,"Twin-turbo S55", "BMW M4 F82"},
    {"BMW M4 G82", "S58B30", I6, CarEuro, 2.993,84,90,9.3,750,7200,503,6250,650,2750, "1-5-3-6-2-4","ZF 8HP 8AT",ZF8B,3.154,2.10,1660,1.02,0,CarAuto,CarTurbo,1.0,.8,"Competition; S58", "BMW M4 G82"},
    {"BMW E39 M5", "S62B50", BmwV8, CarEuro, 4.941,94,89,11.0,850,7000,394,6600,500,3800, "1-5-4-8-6-3-7-2","S6S420G 6MT",BMW6,3.150,2.04,1795,.95,0,CarManual,CarNA,0,0,"S62; individual throttles", "BMW E39 M5 / Getrag 420G"},
    {"BMW E60 M5 V10", "S85B50", OddV10, CarEuro, 4.999,92,75.2,12.0,850,8250,500,7750,520,6100, "1-6-5-10-2-7-3-8-4-9","SMG III 7SMG","3.985,2.652,1.806,1.392,1.159,1.000,0.833",3.620,2.08,1820,.98,0,CarSequential,CarNA,0,0,"Odd-fire 54/90; 8250 rpm", "BMW E60 M5 / E92 service training"},
    {"BMW F90 M5", "S63B44T4", V8, CarEuro, 4.395,89,88.3,10.0,750,7200,600,6000,750,1800, "1-5-4-8-6-3-7-2","ZF 8HP 8AT",ZF8B,3.154,2.10,1930,1.10,2,CarAuto,CarTurbo,1.2,.8,"F90 Competition; hot-V twins", "BMW F90 M5"},
    {"BMW 1M", "N54B30TO", I6, CarEuro, 2.979,84,89.6,10.2,750,7000,335,5900,450,1500, "1-5-3-6-2-4","GS6-45BZ 6MT","4.110,2.320,1.540,1.180,1.000,0.850",3.150,2.02,1495,.95,0,CarManual,CarTurbo,.8,.8,"N54; twin turbos", "BMW 1M"},
    {"Audi RS2 Avant", "ADU", I5, CarEuro, 2.226,81,86.4,9.0,850,7200,311,6500,410,3000, "1-2-4-5-3","01E 6MT",AUDI6,4.111,2.02,1600,1.02,2,CarManual,CarTurbo,.95,.9,"Porsche-developed; K24", "Audi RS2 / Car and Driver"},
    {"Audi RS4 B5", "ASJ / AZR", V6, CarEuro, 2.671,81,86.4,9.0,850,7200,375,7000,440,2500, "1-4-3-6-2-5","01E 6MT",AUDI6,4.111,2.02,1620,1.03,2,CarManual,CarTurbo,1.0,.8,"Twin K04; quattro", "Audi RS4 B5 / Car and Driver"},
    {"Audi RS4 B7", "BNS", V8, CarEuro, 4.163,84.5,92.8,12.5,850,8250,420,7800,430,5500, "1-5-4-8-6-3-7-2","0A3 6MT","3.667,2.158,1.520,1.133,0.919,0.778",4.111,2.04,1650,1.04,2,CarManual,CarNA,0,0,"4.2 FSI; 8250 rpm", "Audi RS4 B7 / Car and Driver"},
    {"Audi RS6 C7", "CEUC 4.0 TFSI", V8, CarEuro, 3.993,84.5,89,10.1,750,7000,560,5700,700,1750, "1-5-4-8-6-3-7-2","ZF 8HP 8AT",ZF8B,3.080,2.10,1950,1.08,2,CarAuto,CarTurbo,1.2,.8,"Twin turbo hot-V", "Audi RS6 / Car and Driver"},
    {"Audi TT RS 8S", "DAZA", I5, CarEuro, 2.480,82.5,92.8,10.0,850,7000,400,5850,480,1700, "1-2-4-5-3","DL501 7DCT","3.579,2.750,1.884,1.198,0.804,0.835,0.638",4.375,2.04,1450,1.04,2,CarDct,CarTurbo,1.2,.8,"Five-cylinder warble", "Audi TT RS / RS3"},
    {"Audi R8 V8", "BYH 4.2 FSI", V8, CarEuro, 4.163,84.5,92.8,12.5,850,8250,420,7800,430,4500, "1-5-4-8-6-3-7-2","R8 6MT","3.133,2.045,1.481,1.161,0.943,0.763",4.110,2.10,1560,1.04,2,CarManual,CarNA,0,0,"4.2 FSI; gated manual", "Audi R8 V8"},
    {"Audi R8 V10", "BUJ 5.2 FSI", OddV10, CarEuro, 5.204,84.5,92.8,12.5,850,8700,525,8000,530,6500, "1-6-5-10-2-7-3-8-4-9","DL800 7DCT",R8DCT,4.458,2.10,1630,1.08,2,CarDct,CarNA,0,0,"Odd-fire 54/90; V10", "Audi R8 V10"},
    {"Golf R32", "EA390 VR6", V6, CarEuro, 3.189,84,95.9,11.3,750,7000,241,6250,320,2800, "1-5-3-6-2-4","02M 6MT","3.300,1.944,1.308,1.029,0.839,0.677",3.940,1.99,1450,1.02,2,CarManual,CarNA,0,0,"Mk4 R32; narrow-angle VR6", "VW Golf Mk4 R32"},
    {"Golf R Mk7", "EA888 CJX", I4, CarEuro, 1.984,82.5,92.8,9.6,750,7000,292,5400,380,1800, "1-3-4-2","DQ250 6DCT","2.92,1.83,1.31,0.97,1.04,0.81",4.770,2.02,1470,1.05,2,CarDct,CarTurbo,1.0,.8,"Mk7 Golf R; Haldex", "VW Golf R Mk7"},
    {"Golf GTI Mk7", "EA888 CHH", I4, CarEuro, 1.984,82.5,92.8,9.6,750,6800,220,4500,350,1500, "1-3-4-2","MQ350 6MT","3.36,2.09,1.47,1.10,1.11,0.88",3.940,2.02,1350,.85,1,CarManual,CarTurbo,.8,.8,"Mk7 GTI; 220 PS", "VW Golf GTI Mk7"},
    {"Mercedes C63 6.2", "M156", AmgV8, CarEuro, 6.208,102.2,94.6,11.3,750,7500,451,6800,600,5000, "1-5-4-8-6-3-7-2","AMG 7AT","4.38,2.86,1.92,1.37,1.00,0.82,0.73",3.060,2.04,1740,.96,0,CarAuto,CarNA,0,0,"W204 C63; hand-built M156", "Mercedes C63 AMG"},
    {"Mercedes E55 AMG", "M113K", AmgV8, CarEuro, 5.439,97,92,9.0,750,6500,469,6100,700,2650, "1-5-4-8-6-3-7-2","5G-Tronic 5AT","3.59,2.19,1.41,1.00,0.83",2.820,2.04,1810,.92,0,CarAuto,CarRoots,.8,.8,"W211 E55; twin-screw", "Mercedes E55 AMG"},
    {"Mercedes SLR", "M155", AmgV8, CarEuro, 5.439,97,92,8.8,750,7000,617,6500,780,3250, "1-5-4-8-6-3-7-2","AMG 5AT","3.59,2.19,1.41,1.00,0.83",3.060,2.12,1768,.99,0,CarAuto,CarRoots,.9,.8,"McLaren SLR; twin-screw", "Mercedes SLR McLaren"},
    {"Porsche 930 Turbo", "930/66", Boxer6, CarEuro, 3.299,97,74.4,7.0,850,6800,300,5500,412,4000, "1-6-2-4-3-5","915 4MT","2.25,1.304,0.969,0.767",4.222,1.96,1300,.82,0,CarManual,CarTurbo,.8,1.3,"1978–89; single KKK turbo", "Porsche 911 Turbo buyer guides"},
    {"Porsche 964 Turbo", "M30/69", Boxer6, CarEuro, 3.600,100,76.4,7.5,850,6800,360,5500,520,4200, "1-6-2-4-3-5","G50 5MT","3.154,1.895,1.333,1.034,0.842",3.444,2.02,1470,.86,0,CarManual,CarTurbo,.8,1.2,"1993 3.6; single KKK", "Porsche 911 Turbo buyer guides"},
    {"Porsche 993 Turbo", "M64/60", Boxer6, CarEuro, 3.600,100,76.4,8.0,850,6800,408,5750,540,4500, "1-6-2-4-3-5","G50/21 6MT","3.154,1.895,1.333,1.034,0.842,0.711",3.444,2.04,1500,1.08,2,CarManual,CarTurbo,.8,1.0,"First twin-turbo AWD 911", "Porsche 911 Turbo buyer guides"},
    {"Porsche 997 Turbo", "M97/70", Boxer6, CarEuro, 3.600,100,76.4,9.0,850,7000,480,6000,620,1950, "1-6-2-4-3-5","G97 6MT","3.82,2.15,1.56,1.21,0.97,0.83",3.444,2.08,1580,1.10,2,CarManual,CarTurbo,1.0,.8,"997.1; VTG turbos", "Porsche 911 Turbo / 997"},
    {"Porsche 991 Turbo", "MA1/51", Boxer6, CarEuro, 3.800,102,77.5,9.8,850,7200,520,6000,660,1950, "1-6-2-4-3-5","PDK 7DCT",PDK7,3.440,2.08,1670,1.12,2,CarDct,CarTurbo,1.1,.8,"991.1; PDK only", "Porsche 911 Turbo buyer guides"},
    {"Porsche 992 Turbo", "MA2/70", Boxer6, CarEuro, 3.745,102,76.4,10.2,850,7200,572,6500,750,2250, "1-6-2-4-3-5","PDK 8DCT","3.91,2.29,1.58,1.18,0.94,0.79,0.62,0.50",3.440,2.08,1715,1.14,2,CarDct,CarTurbo,1.2,.8,"992 Turbo; 8-speed PDK", "Porsche 911 Turbo buyer guides"},
    {"Porsche 997 GT3", "M97/76", Boxer6, CarEuro, 3.600,100,76.4,12.0,900,8400,415,7600,405,5500, "1-6-2-4-3-5","G97 6MT","3.82,2.15,1.56,1.21,0.97,0.83",3.440,2.08,1395,1.08,0,CarManual,CarNA,0,0,"Mezger; 8400 rpm", "Porsche GT3 / 997"},
    {"Porsche 991 GT3 RS", "MA1/76", Boxer6, CarEuro, 3.996,102,81.5,13.3,900,9000,520,8250,470,6000, "1-6-2-4-3-5","PDK 7DCT","3.75,2.381,1.700,1.344,1.114,0.957,0.844",4.188,2.08,1430,1.15,0,CarDct,CarNA,0,0,"991.2 RS; 9000 rpm", "Porsche GT3 RS / 991"},
    {"Porsche Cayman GT4", "MA1.22", Boxer6, CarEuro, 3.800,102,77.5,12.5,900,8000,385,7400,420,4750, "1-6-2-4-3-5","GT4 6MT","3.82,2.15,1.56,1.21,0.97,0.83",3.890,2.04,1340,1.08,0,CarManual,CarNA,0,0,"981 GT4; 3.8 flat-six", "Porsche Cayman GT4"},
    {"Ferrari F355", "F129B", FlatV8, CarEuro, 3.496,85,77,11.0,950,8500,375,8250,363,6000, "1-5-3-7-4-8-2-6","F355 6MT","3.30,2.16,1.61,1.27,1.03,0.82",4.300,2.04,1350,1.00,0,CarManual,CarNA,0,0,"Five valves/cylinder; flat-plane", "Ferrari F355 / Ferrari FL"},
    {"Ferrari F430", "F136 E", FlatV8, CarEuro, 4.308,92,81,11.3,900,8500,483,8500,465,5250, "1-5-3-7-4-8-2-6","F430 6MT","3.29,2.16,1.61,1.27,1.03,0.82",4.300,2.08,1450,1.04,0,CarManual,CarNA,0,0,"F136 flat-plane", "Ferrari F430 owner manual"},
    {"Ferrari 458 Italia", "F136 FB", FlatV8, CarEuro, 4.497,94,81,12.5,900,9000,562,9000,540,6000, "1-5-3-7-4-8-2-6","7DCL750 7DCT",FERRARI7,5.140,2.08,1485,1.08,0,CarDct,CarNA,0,0,"Direct injection; 9000 rpm", "Ferrari 458 / ratios"},
    {"Ferrari 488 GTB", "F154 CB", FlatV8, CarEuro, 3.902,86.5,83,9.4,850,8000,661,8000,760,3000, "1-5-3-7-4-8-2-6","7DCL750 7DCT","3.334,2.285,1.728,1.369,1.115,0.875,0.642",4.380,2.08,1475,1.10,0,CarDct,CarTurbo,1.2,.8,"Twin-scroll IHI twins", "Ferrari 488 / ratios"},
    {"Ferrari F8 Tributo", "F154 CD", FlatV8, CarEuro, 3.902,86.5,83,9.4,850,8000,710,8000,770,3250, "1-5-3-7-4-8-2-6","7DCL750 7DCT","3.334,2.285,1.728,1.369,1.115,0.875,0.642",4.380,2.08,1435,1.12,0,CarDct,CarTurbo,1.3,.8,"Twin-turbo flat-plane", "Ferrari F8 Tributo"},
    {"Lamborghini Gallardo", "L140 5.0", OddV10, CarEuro, 4.961,82.5,92.8,11.5,900,8500,500,7800,510,4500, "1-6-5-10-2-7-3-8-4-9","E-gear 6SMG","3.13,2.59,1.96,1.24,0.98,0.84",3.940,2.10,1430,1.08,2,CarSequential,CarNA,0,0,"Early 5.0; odd-fire V10", "Lamborghini Gallardo"},
    {"Lamborghini Huracan", "L539 5.2", OddV10, CarEuro, 5.204,84.5,92.8,12.7,900,8700,610,8250,560,6500, "1-6-5-10-2-7-3-8-4-9","LDF 7DCT",LDF,4.890,2.17,1422,1.12,2,CarDct,CarNA,0,0,"LP610; odd-fire V10", "Lamborghini Huracan"},
    {"Murcielago V12", "L535 6.2", V12, CarEuro, 6.192,87,86.8,10.7,850,8000,572,7500,650,5400, "1-7-4-10-2-8-6-12-3-9-5-11","Murcielago 6MT","3.09,2.20,1.66,1.31,1.08,0.89",3.550,2.12,1650,1.08,2,CarManual,CarNA,0,0,"Early 6.2 V12; AWD", "Lamborghini Murcielago"},
    {"McLaren 720S", "M840T", FlatV8, CarEuro, 3.994,93,73.5,9.7,850,8500,710,7500,770,5500, "1-8-3-6-4-5-2-7","SSG 7DCT",MCLAREN7,3.308,2.10,1419,1.08,0,CarDct,CarTurbo,1.2,.8,"Flat-plane twin-turbo", "M-Engineering firing order / McLaren ratios"},
    {"McLaren 765LT", "M840T LT", FlatV8, CarEuro, 3.994,93,73.5,9.7,850,8500,755,7500,800,5500, "1-8-3-6-4-5-2-7","SSG 7DCT",MCLAREN7,3.804,2.10,1339,1.12,0,CarDct,CarTurbo,1.3,.8,"15% shorter final than 720S", "M-Engineering firing order / McLaren ratios"},
    {"McLaren P1", "M838T Hybrid", FlatV8, CarEuro, 3.799,93,69.9,9.0,850,8500,727,7500,719,4000, "1-8-3-6-4-5-2-7","SSG 7DCT",MCLAREN7,3.308,2.10,1490,1.10,0,CarDct,CarTurbo,1.3,.8,"Engine only; hybrid adds 177 hp", "M-Engineering firing order / McLaren P1"},
    {"Aston V12 Vantage", "AM11 V12", V12, CarEuro, 5.935,89,79.5,10.9,850,7500,510,6500,570,5750, "1-7-5-11-3-9-6-12-2-8-4-10","Graziano 6MT","3.54,2.06,1.42,1.00,0.83,0.71",3.710,2.10,1680,1.04,0,CarManual,CarNA,0,0,"V12 Vantage; manual", "Aston Martin V12 Vantage"},
    {"Jaguar F-Type SVR", "AJ133 SVR", V8, CarEuro, 5.000,92.5,93,9.5,750,6500,575,6500,700,3500, "1-5-4-8-6-3-7-2","ZF 8HP 8AT",ZF8B,3.310,2.10,1705,1.04,2,CarAuto,CarRoots,.9,.8,"5.0 supercharged V8", "Jaguar F-Type SVR"},
    {"Volvo 850R", "B5234T5", I5, CarEuro, 2.319,81,90,8.5,850,6500,240,5600,300,2100, "1-2-4-5-3","M56 5MT","3.071,1.900,1.220,0.970,0.730",3.770,1.99,1450,.82,1,CarManual,CarTurbo,.8,1.0,"Whiteblock; 20-valve turbo five", "Volvo 850R"},
    {"Saab 9-3 Viggen", "B235R", I4, CarEuro, 2.290,90,90,9.25,850,6500,230,5500,350,2500, "1-3-4-2","F35 5MT","3.38,1.76,1.18,0.89,0.70",3.820,2.00,1460,.83,1,CarManual,CarTurbo,.9,1.0,"Mitsubishi TD04; Viggen", "Saab 9-3 Viggen"},
    {"Hyundai Genesis Coupe", "Lambda 3.8 GDI", V6, CarJdm, 3.778,96,87,11.5,750,7000,348,6400,400,5300, "1-2-3-4-5-6","Genesis 6MT","3.848,2.317,1.623,1.233,1.000,0.794",3.727,2.04,1550,.86,0,CarManual,CarNA,0,0,"2013+ 3.8 GDI; RWD", "Hyundai Genesis Coupe"},
    {"Kia Stinger GT", "Lambda 3.3 TT", V6, CarJdm, 3.342,92,83.8,10.0,750,7000,365,6000,510,1300, "1-2-3-4-5-6","8HP 8AT",ZF8B,3.540,2.10,1730,.92,0,CarAuto,CarTurbo,1.0,.8,"Twin turbo; RWD GT", "Kia Stinger / Genesis G70"},
    {"Genesis G70 3.3T", "Lambda G70", V6, CarJdm, 3.342,92,83.8,10.0,750,7000,365,6000,510,1300, "1-2-3-4-5-6","8HP 8AT",ZF8B,3.540,2.10,1740,.95,2,CarAuto,CarTurbo,1.0,.8,"AWD G70; twin turbo", "Genesis G70 / Kia Stinger"},
    {"Holden Commodore SS", "LS1 Holden", GmV8, CarAus, 5.665,99,92,10.1,700,6500,350,5600,495,4400, "1-8-7-2-6-5-4-3","T56 6MT",M6,3.460,2.05,1650,.87,0,CarManual,CarNA,0,0,"VT/VX SS LS1", "Holden Commodore SS"},
    {"Falcon XR6 Turbo", "Barra 270T", I6, CarAus, 3.984,92.26,99.31,8.8,750,6000,362,5250,533,2000, "1-5-3-6-2-4","T5 5MT","3.36,2.07,1.35,1.00,0.71",3.450,2.08,1660,.88,0,CarManual,CarTurbo,.8,.9,"FG; Garrett GT3582R", "Ford Barra / Falcon XR6"},
    {"Patrol TB48", "TB48DE", I6, CarAus, 4.759,99.5,102,9.0,750,6000,245,4800,400,3600, "1-5-3-6-2-4","FS5R50B 5MT","3.70,2.15,1.41,1.00,0.81",4.111,2.42,2600,.85,2,CarManual,CarNA,0,0,"Y61 Patrol; 4.8 inline-six", "Nissan Patrol TB48"},
    {"Land Cruiser 1FZ", "1FZ-FE", I6, CarAus, 4.477,100,95,9.0,750,6000,212,4600,373,3200, "1-5-3-6-2-4","H151F 5MT","4.08,2.29,1.40,1.00,0.85",4.111,2.42,2500,.85,2,CarManual,CarNA,0,0,"FZJ80; naturally aspirated", "Toyota Land Cruiser 1FZ"},
    {"Cummins 5.9 12V", "6BT 12V", I6, CarDiesel, 5.883,102,120,17.5,700,3200,160,2500,542,1700, "1-5-3-6-2-4","NV4500 5MT","5.61,3.04,1.67,1.00,0.73",3.540,2.38,2380,.87,0,CarManual,CarTurbo,1.0,1.8,"Mechanical P7100", "Cummins 6BT"},
    {"Cummins 6.7", "ISB 6.7", I6, CarDiesel, 6.690,107,124,17.3,700,3200,400,2800,1356,1600, "1-5-3-6-2-4","68RFE 6AT","3.23,1.84,1.41,1.00,0.82,0.62",3.730,2.42,2700,.90,0,CarAuto,CarTurbo,1.3,1.3,"Common rail; VGT", "Ram Cummins 6.7"},
    {"Duramax 6.6 LBZ", "LBZ", V8, CarDiesel, 6.599,103,99,16.8,700,3250,360,3200,881,1600, "1-2-7-8-4-5-6-3","Allison 1000 6AT","3.094,1.809,1.406,1.000,0.711,0.614",3.730,2.40,2600,.90,0,CarAuto,CarTurbo,1.3,1.25,"VGT common rail", "GM Duramax LBZ"},
    {"Power Stroke 6.7", "6.7 Scorpion", FordV8, CarDiesel, 6.700,99,108,16.2,650,4000,400,2800,1085,1600, "1-3-7-2-6-5-4-8","6R140 6AT","3.97,2.32,1.52,1.15,0.86,0.67",3.550,2.42,2850,.94,2,CarAuto,CarTurbo,1.2,1.25,"VGT; common rail", "Ford 6.7 Power Stroke"},
    {"4-Rotor Custom", "26B / 4-rotor", Rotary4, CarJdm, 2.616,0,0,9.0,950,9500,700,9000,650,6500, "1-3-2-4","Custom 6MT",R346,3.900,2.08,1250,.95,0,CarManual,CarNA,0,0,"Four 654 cc rotors; custom platform", "Mazda 26B architecture; custom target"},
    {"Corvette C8 ZR1", "LT7", FlatV8, CarUs, 5.463,104.25,80,9.8,850,8000,1064,7000,1123,6000, "1-4-3-8-7-6-5-2","TR-9080 8DCT","2.91,1.76,1.22,0.88,0.65,0.51,0.40,0.33",5.560,2.12,1665,1.12,0,CarDct,CarTurbo,1.5,.8,"Twin-turbo flat-plane; 2025", "Chevrolet C8 ZR1"},
    {"Audi RS6 C5", "BCY", V8, CarEuro, 4.172,84.5,93,9.3,850,7000,450,6400,560,1950, "1-5-4-8-6-3-7-2","5HP24A 5AT","3.571,2.200,1.505,1.000,0.804",3.700,2.08,1840,1.02,2,CarAuto,CarTurbo,1.0,.8,"C5; Cosworth biturbo", "Audi RS6 / C5 ratios"},
    {"Audi RS6 C6 V10", "BUH", OddV10, CarEuro, 4.991,84.5,89,10.5,850,7500,580,6250,650,1500, "1-6-5-10-2-7-3-8-4-9","6HP28A 6AT","4.171,2.340,1.521,1.143,0.867,0.691",3.310,2.08,1985,1.05,2,CarAuto,CarTurbo,1.2,.8,"C6; common-pin 90/54 V10 biturbo", "Audi SSP 431 / C6 ratios"},
    {"Porsche 992 GT3 RS", "MA2.2 GT3", Boxer6, CarEuro, 3.996,102,81.5,13.3,900,9000,518,8500,465,6300, "1-6-2-4-3-5","PDK 7DCT",PDK7,3.440,2.08,1450,1.18,0,CarDct,CarNA,0,0,"992 RS; 525 PS; 9000 rpm", "Porsche GT3 RS generations"},
    {"Genesis Coupe 2.0T", "Theta II 2.0T", I4, CarJdm, 1.998,86,86,9.5,750,7000,274,6000,373,2000, "1-3-4-2","Genesis 6MT","3.848,2.317,1.623,1.233,1.000,0.794",3.727,2.04,1495,.82,0,CarManual,CarTurbo,.8,.8,"2013+ 2.0T; RWD", "Hyundai Genesis Coupe"},
    {"Cummins 5.9 24V", "ISB 24V", I6, CarDiesel, 5.883,102,120,17.2,700,3200,325,2900,813,1600, "1-5-3-6-2-4","47RE 4AT","2.45,1.55,1.00,0.70",3.730,2.38,2500,.89,0,CarAuto,CarTurbo,1.2,1.5,"24-valve common rail", "Cummins 5.9 ISB"},
    {"Power Stroke 7.3", "7.3 Navistar", V8, CarDiesel, 7.298,104.4,106.2,17.5,650,3400,275,2800,712,1600, "1-2-7-3-4-5-6-8","4R100 4AT","2.71,1.54,1.00,0.71",3.730,2.42,2800,.90,0,CarAuto,CarTurbo,1.0,1.5,"HEUI; 7.3 Power Stroke", "Ford 7.3 Power Stroke"},
    {"Power Stroke 6.0", "6.0 Navistar", V8, CarDiesel, 5.954,95,105,18.0,650,4000,325,3300,759,2000, "1-2-7-3-4-5-6-8","5R110W 5AT","3.11,2.20,1.55,1.00,0.71",3.730,2.42,2800,.90,0,CarAuto,CarTurbo,1.2,1.3,"HEUI; VGT", "Ford 6.0 Power Stroke"},
    // Exotics and heroes. Appended, so earlier numbers stay put.
    {"Lexus LFA", "1LR-GUE", V10, CarJdm, 4.805,88,79,12.0,900,9000,552,8700,480,6800, "even 72 degrees, side to side","ASG 6SEQ","3.231,2.188,1.609,1.233,0.970,0.795",4.302,2.17,1560,1.05,0,CarSequential,CarNA,0,0,"4.8 V10; equal-length manifolds; 9000 rpm", "Lexus LFA specification; final includes the 1.259 counter gear", .65, /*w*/1.22},
    {"Ferrari F40", "F120A", FlatV8, CarEuro, 2.936,82,69.5,7.7,1000,7750,471,7000,577,4000, "1-5-3-7-4-8-2-6","F40 5MT","2.77,1.72,1.23,0.96,0.77",3.830,2.09,1330,.98,0,CarManual,CarTurbo,1.1,1.15,"2.9 flat-plane; twin IHI turbos; no aids", "Ferrari F40; final estimated from top speed", .65, /*w*/0.97},
    {"Porsche Carrera GT", "M80/01", V10, CarEuro, 5.733,98,76,12.0,900,8400,605,8000,590,5750, "68 and 76 degrees, side to side","Carrera GT 6MT","3.20,1.87,1.36,1.07,0.90,0.75",4.440,2.23,1450,1.08,0,CarManual,CarNA,0,0,"5.7 V10; 68 degree racing block", "Porsche Carrera GT", .77, /*w*/1.18},
    {"Ferrari 812", "F140GA", V12, CarEuro, 6.496,94,78,13.6,900,8900,789,8500,718,7000, "1-7-5-11-3-9-6-12-2-8-4-10","F1 7DCT","3.08,2.19,1.63,1.29,1.03,0.84,0.69",4.700,2.29,1630,1.05,0,CarDct,CarNA,0,0,"6.5 V12; 8900 rpm; the last of its kind", "Ferrari 812 Superfast; final estimated", .75, /*w*/1.40},
    {"Koenigsegg Jesko", "Jesko 5.0 V8", FlatV8, CarEuro, 5.065,92,95.25,8.6,900,8500,1280,7800,1450,5100, "flat-plane, side to side","LST 9-speed","4.720,3.644,2.874,2.250,1.737,1.370,1.078,0.833,0.657",3.700,2.29,1500,1.18,0,CarDct,CarTurbo,1.7,.85,"5.0 flat-plane; twin turbo; nine speeds", "Koenigsegg Jesko; final estimated", .62, /*w*/1.10},
    {"Shelby GT350", "5.2 Voodoo", FlatV8, CarUs, 5.163,94,93,12.0,800,8250,526,7500,582,4750, "1-5-4-8-3-7-2-6","TR-3160 6MT","3.253,2.233,1.61,1.24,1.00,0.63",3.730,2.16,1715,.96,0,CarManual,CarNA,0,0,"5.2 flat-plane Mustang; uneven headers", "Ford GT350", .88, /*w*/1.24},
    {"Lancer Evo X", "4B11T", I4, CarJdm, 1.998,86,86,9.0,800,7200,291,6500,407,4000, "1-3-4-2","W5M6A 5MT","2.857,1.950,1.444,1.096,0.761",4.687,2.05,1600,1.00,2,CarManual,CarTurbo,1.4,.95,"Aluminium block; twin-scroll; S-AWC", "Mitsubishi Evolution X", .80, /*w*/0.81},
    {"Impreza 22B STI", "EJ22G", Boxer4, CarJdm, 2.212,96.9,75,8.0,800,7500,276,6000,363,3200, "1-3-2-4","22B 5MT","3.083,2.062,1.545,1.151,0.825",4.444,1.95,1270,1.00,2,CarManual,CarTurbo,1.1,.95,"2.2 closed deck; unequal headers; 400 made", "Subaru Impreza 22B", .74, /*w*/0.81},
    {"Civic FL5 Type R", "K20C1", I4, CarJdm, 1.996,86,85.9,9.8,800,7000,315,6500,420,2600, "1-3-4-2","FL5 6MT","3.625,2.115,1.529,1.125,0.911,0.734",3.842,2.02,1430,.84,1,CarManual,CarTurbo,1.6,.75,"Turbo K20; rev-match six-speed", "Honda Civic Type R FL5", .74, /*w*/0.79},
    {"Delta Integrale", "Lampredi 16V", I4, CarEuro, 1.995,84,90,8.0,850,6800,212,5750,314,2500, "1-3-4-2","Integrale 5MT","3.500,2.176,1.523,1.156,0.916",3.111,1.86,1340,.95,2,CarManual,CarTurbo,1.0,1.05,"Evo II; T3 turbo; six rally titles", "Lancia Delta HF Integrale Evoluzione", .82, /*w*/0.77},
    {"Focus RS", "2.3 EcoBoost RS", I4, CarEuro, 2.261,87.55,94,9.4,800,6800,345,6000,470,2000, "1-3-4-2","MMT6 6MT","3.231,1.952,1.321,1.029,1.129,0.943",4.063,2.05,1569,1.00,2,CarManual,CarTurbo,1.6,.75,"Mk3; rear drive units; launch pops", "Ford Focus RS Mk3; two final drives", .80, /*w*/0.81},
    {"Fiesta ST", "1.5 EcoBoost ST", I3, CarEuro, 1.497,84,90,9.7,850,6500,197,6000,290,1600, "1-2-3","B6 6MT","3.583,1.952,1.290,0.971,0.775,0.651",4.313,1.95,1262,.78,1,CarManual,CarTurbo,1.4,.65,"Three cylinders; Quaife diff", "Ford Fiesta ST 2018", .70, /*w*/0.76},
    {"Mazda 787B", "R26B", Rotary4, CarJdm, 2.616,0,0,10.0,1400,9000,690,8600,608,6500, "1-3-2-4","Porsche 5MT","2.50,1.82,1.40,1.14,0.95",3.590,2.23,830,1.40,0,CarManual,CarNA,0,0,"Le Mans 1991; peripheral ports; 9000 rpm", "Mazda R26B; gear ratios estimated", .85, /*w*/1.49},
    {"Suzuki Hayabusa", "Hayabusa 1340", I4, CarJdm, 1.340,81,65,12.5,1150,10800,187,9500,150,7000, "1-2-4-3","Hayabusa 6-speed","2.615,1.937,1.526,1.285,1.136,1.043",3.813,2.00,345,1.05,0,CarSequential,CarNA,0,0,"1340 cc; the bike that hit 300", "Suzuki Hayabusa; final includes the primary", .31, /*w*/1.47},
};
#undef M6
#undef T56
#undef ZF8
#undef ZF8B
#undef GM8
#undef GM10
#undef PDK7
#undef BMW6
#undef HONDA6
#undef NISSAN5
#undef R326
#undef R346
#undef MAZDA5
#undef S155
#undef R8DCT
#undef LDF
#undef AUDI6
#undef FERRARI7
#undef BMWDCT
#undef FORD10
#undef GM4
#undef NISSAN7
#undef MCLAREN7
static constexpr int stockCarCount = sizeof(stockCars) / sizeof(stockCars[0]);
static constexpr int carEngineOffset = 114;
static constexpr int firstStockCount = 131, firstTunedCount = 30;     // catalog before the later additions; build numbers depend on it

// Indexes refer to the stock catalog above; the build picker appends stock and
// tuned entries without changing any legacy engine/build ID.
enum StockIndex { S13, S14, S15, SX180, R32, R33, R34, Z32, Z350, Z370, AE86, MR2, CELICA, CHASER, ARISTO, NSX30, NSX32, AP1, DC2, DC5, EK9, EP3, FD2, PRELUDE, DSM, VR4, GC8, GDB, EJ257, FC, FD, RX8, NA, NB, NC, ND, COSMO, FOX, SN95, TERMINATOR, GT500S197, GT500S550, IROC, CAMSS, ZL1, C5Z, C6Z, C6ZR, C7Z, C7ZR, C8Z, CHALLHC, CHARGHC, CHALLRE, CHARGRE, DEMON170, VIPER, TRX, RAPTOR, GNX, WS6, CTSV, ATSV, E30, E36, E46, E92, M2, M4F, M4G, E39, E60, F90, M1, RS2, RS4B5, RS4B7, RS6, TTRS, R8V8, R8V10, R32VW, GOLFR, GTI, C63, E55, SLR, P930, P964, P993, P997, P991, P992, GT3, GT3RS, GT4, F355, F430, F458, F488, F8, GALLARDO, HURACAN, MURCI, M720, M765, P1, ASTON, JAG, VOLVO, SAAB, GENESIS, STINGER, G70, HOLDEN, FALCON, PATROL, LAND, CUM59, CUM67, DURAMAX, POWER, FOURROTOR, C8ZR, RS6C5, RS6C6, GT3RS992, GENESIS2, CUM24, POWER73, POWER60, LFA, F40, CARRERAGT, F812, JESKO, GT350, EVOX, IMP22B, FL5, DELTA, FOCUSRS, FIESTAST, M787B, BUSA };
static_assert(BUSA + 1 == stockCarCount, "stock index must match catalog");

static const TunedCar tunedCars[] = {
    {"Turbo K20 Civic", -100, CarJdm,3, 550,520,1.5,1120,.90, .86,1.15,.18,.95,4200,0,4.764,1.94,1,0,2,1,CarManual,"3.266,2.130,1.517,1.147,0.921,0.738","K20 6MT","E85","245/45R16 drag radial","3 inch straight-through","Spark / 8600","K20A turbo; forged rods; intercooler"},
    {"Turbo K24 Civic", -101, CarJdm,3, 650,610,1.8,1150,.92, .88,1.18,.18,1.05,4300,0,4.764,1.94,1,0,2,1,CarManual,"3.266,1.880,1.354,1.027,0.825,0.659","K24 6MT","E85","255/40R17 drag radial","3 inch titanium","Spark / 8500","K24A2 turbo; 2.354 L; forged"},
    {"AWD K Integra", DC5, CarJdm,3, 700,650,1.8,1280,1.12, .86,1.18,.15,1.1,4500,0,4.764,1.95,2,0,2,1,CarManual,"3.266,2.130,1.517,1.212,0.972,0.780","AWD K 6MT","E85","255/40R17 drag radial","3 inch twin exit","Spark / 8800","AWD conversion; K20; front/rear split"},
    {"Turbo J TL Sleeper", -98, CarSleeper,3, 650,720,1.6,1600,.88, 1.05,1.15,.22,1.1,4200,0,3.285,2.00,1,0,1,1,CarManual,"3.933,2.478,1.700,1.250,0.975,0.770","TL 6MT","93","245/40R18 street","3 inch quiet muffler","Spark / 7600","J32A2 turbo; sleeper exterior"},
    {"Turbo J Accord", -99, CarSleeper,3, 700,760,1.7,1550,.88, 1.08,1.15,.22,1.15,4200,0,3.550,2.04,1,0,2,1,CarManual,"3.933,2.478,1.700,1.250,0.976,0.771","Accord 6MT","E85","245/40R18 street","3 inch quiet muffler","Spark / 7600","J35Z2 turbo; sleeper exterior"},
    {"SC J32 TL", -98, CarSleeper,2, 420,460,0.7,1580,.84, 1.05,1.08,.23,0,3500,0,3.285,2.00,1,0,1,0,CarManual,"3.933,2.478,1.700,1.250,0.975,0.770","TL 6MT","93","245/40R18 street","2.75 inch sport","Spark / 7400","J32A2 supercharged; pulley tune"},
    {"SC J35 Accord", -99, CarSleeper,2, 450,490,0.8,1550,.84, 1.07,1.08,.23,0,3500,0,3.550,2.04,1,0,1,0,CarManual,"3.933,2.478,1.700,1.250,0.976,0.771","Accord 6MT","93","245/40R18 street","2.75 inch sport","Spark / 7400","J35Z2 supercharged; pulley tune"},
    {"Supra 1000 Big Single", ARISTO, CarJdm,4, 1000,1080,2.4,1510,1.04, 1.15,1.24,.20,1.65,4800,1,3.266,2.08,0,0,3,1,CarManual,"3.827,2.360,1.685,1.312,1.000,0.793","V160 6MT","Race","315/40R18 drag radial","4 inch single exit","Spark / 8500","2JZ-GTE; 1000 hp; big single; E85/race"},
    {"R34 RB26 800", R34, CarJdm,4, 800,820,2.0,1530,1.12, 1.01,1.17,.20,1.35,4500,1,3.545,2.04,2,0,2,1,CarManual,"3.827,2.360,1.685,1.312,1.000,0.793","Getrag 6MT","E85","275/35R18 drag radial","3.5 inch titanium","Spark / 8500","RB26DETT; 800 hp; big single"},
    {"S15 SR20 500", S15, CarJdm,3, 500,500,1.7,1250,.94, .94,1.15,.19,1.08,4200,1,3.692,1.98,0,0,2,1,CarManual,"3.626,2.200,1.541,1.213,1.000,0.767","S15 6MT","E85","255/40R17 street","3 inch straight-through","Spark / 8000","SR20DET; 500 hp; upgraded turbo"},
    {"FD 13B Bridgeport", FD, CarJdm,3, 450,410,1.3,1260,.90, 1.08,1.15,.19,1.0,4500,1,4.100,2.02,0,0,2,1,CarManual,"3.483,2.015,1.391,1.000,0.719","FD 5MT","E85","255/40R17 street","3 inch rotary resonator","Spark / 9000","Bridgeport; large single; E85"},
    {"FD 20B Swap", COSMO, CarJdm,4, 700,650,1.8,1320,.96, 1.12,1.22,.20,1.3,4500,1,4.100,2.02,0,0,2,1,CarManual,"3.483,2.015,1.391,1.000,0.719","FD 5MT","E85","275/35R18 drag radial","3.5 inch rotary","Spark / 9000","20B three-rotor; FD chassis"},
    {"4-Rotor FD", FOURROTOR, CarJdm,4, 1000,950,2.0,1320,1.02, 1.15,1.25,.18,1.5,4800,1,3.900,2.08,0,0,3,1,CarManual,"3.827,2.360,1.685,1.312,1.000,0.793","Custom 6MT","Race","315/40R18 drag radial","4 inch rotary","Spark / 10000","Four-rotor; 26B-style; 2.616 L"},
    {"Foxbody Turbo LS 750", -113, CarUs,3, 750,850,1.8,1360,1.00, 1.08,1.18,.20,1.25,4500,1,3.730,2.08,0,0,2,1,CarManual,"2.660,1.780,1.300,1.000,0.740,0.500","T56 6MT","E85","275/40R17 drag radial","3.5 inch X-pipe","Spark / 7200","LM7 5.3 single turbo; Fox chassis"},
    {"ProCharged Coyote 750", -32, CarUs,3, 750,760,1.2,1620,.96, 1.12,1.14,.22,0,4500,0,3.730,2.12,0,0,2,1,CarManual,"3.66,2.43,1.69,1.31,1.00,0.65","MT82 6MT","E85","275/40R18 drag radial","3 inch X-pipe","Spark / 7600","Coyote 5.0; centrifugal blower"},
    {"Whipple GT500", GT500S197, CarUs,4, 850,1050,1.6,1760,1.00, 1.08,1.18,.22,0,4500,0,3.310,2.08,0,0,2,1,CarManual,"2.66,1.82,1.30,1.00,0.77,0.50","TR6060 6MT","E85","305/35R20 drag radial","3 inch X-pipe","Spark / 7000","Trinity 5.8; Whipple blower; pulley"},
    {"Huracan Twin Turbo", HURACAN, CarEuro,4, 1200,1150,1.8,1570,1.18, 1.12,1.20,.08,1.2,5000,1,4.890,2.17,2,0,3,1,CarDct,"3.13,2.59,1.96,1.24,0.98,0.98,0.84","LDF 7DCT","Race","325/30R20 drag radial","3.5 inch titanium","Fuel / 9000","5.2 V10; twin turbos; AWD"},
    {"R8 Twin Turbo", R8V10, CarEuro,4, 1200,1150,1.8,1630,1.18, 1.10,1.20,.09,1.2,5000,1,4.458,2.10,2,0,3,1,CarDct,"3.133,2.588,1.880,1.140,0.898,0.884,0.653","DL800 7DCT","Race","325/30R20 drag radial","3.5 inch valved","Fuel / 9000","5.2 V10; twin turbos; AWD"},
    {"Turbo Viper ACR", VIPER, CarUs,4, 1200,1350,1.8,1550,1.10, 1.12,1.22,.20,1.35,4500,1,3.550,2.14,0,0,3,1,CarManual,"2.26,1.58,1.19,1.00,0.77,0.63","TR6060 6MT","Race","345/30R19 drag radial","4 inch side exit","Spark / 7200","8.4 V10; twin turbo; RWD"},
    {"Hellcat E85 Pulley", CHALLHC, CarUs,3, 900,1100,1.4,2000,1.04, 1.04,1.14,.24,0,3500,0,2.620,2.10,0,0,2,1,CarAuto,"4.71,3.14,2.10,1.67,1.29,1.00,0.84,0.67","8HP90 8AT","E85","315/40R18 drag radial","3 inch catback","Fuel / 6800","Smaller blower pulley; E85"},
    {"Demon Drag Pack", DEMON170, CarUs,4, 1025,1281,1.47,1940,1.25, 1.05,1.15,.18,0,2350,0,3.090,2.28,0,1,2,2,CarAuto,"4.71,3.14,2.10,1.67,1.29,1.00,0.84,0.67","8HP90 8AT","E85","315/50R17 slick","3 inch drag exhaust","Fuel / 6800","Demon 170; transbrake; drag pack"},
    {"Evo Anti-Lag", -107, CarJdm,3, 450,520,1.4,1400,1.08, .94,1.12,.20,.9,4200,1,4.529,2.02,2,1,2,1,CarManual,"2.785,1.950,1.444,1.096,0.761","W5M51 5MT","E85","245/40R18 rally","3 inch open","Fuel / 8000","4G63; anti-lag; rally mapping"},
    {"Rally STI", GDB, CarJdm,3, 450,520,1.5,1400,1.10, 1.08,1.12,.20,.9,4200,1,3.900,2.04,2,1,2,1,CarManual,"3.636,2.375,1.761,1.346,0.971,0.756","TY856 6MT","E85","245/40R18 rally","3 inch unequal","Fuel / 8200","EJ207; rally ALS; gravel mapping"},
    {"Time Attack GT-R", R34, CarJdm,4, 850,850,2.0,1450,1.20, .98,1.18,.08,1.15,4800,1,3.545,2.04,2,0,3,1,CarSequential,"2.609,1.934,1.521,1.210,1.000,0.785","OS-88 6SEQ","Race","295/30R18 slick","3.5 inch titanium","Spark / 8500","RB26; aero; sequential; time attack"},
    {"Drift Silvia Angle Kit", S15, CarJdm,3, 500,520,1.7,1250,.74, .94,1.15,.19,1.0,4200,1,3.692,1.98,0,0,1,0,CarManual,"3.626,2.200,1.541,1.213,1.000,0.767","S15 6MT","93","235/40R18 drift","3 inch open","Spark / 8000","SR20; angle kit; low rear grip"},
    {"AWD Drag Civic", -101, CarJdm,4, 1000,850,2.3,1150,1.22, .86,1.25,.12,1.3,5000,1,4.764,1.94,2,0,3,2,CarManual,"3.266,2.130,1.517,1.147,0.921,0.738","AWD K 6MT","Race","255/40R17 slick","4 inch straight-through","Spark / 9200","K24 turbo; AWD drag conversion"},
    {"No-Prep Foxbody", -113, CarUs,4, 850,950,2.0,1320,.86, 1.08,1.24,.18,1.4,4500,1,3.730,2.08,0,0,2,1,CarManual,"2.660,1.780,1.300,1.000,0.740,0.500","T56 6MT","E85","275/40R17 drag radial","4 inch X-pipe","Spark / 7500","Turbo LS; no-prep setup"},
    {"1000hp Compound Diesel", CUM59, CarDiesel,4, 1000,1900,3.0,2500,1.02, 1.35,1.35,.32,1.8,3000,0,3.730,2.38,0,1,3,1,CarAuto,"3.23,1.84,1.41,1.00,0.82,0.62","68RFE 6AT","Race diesel","315/40R18 drag radial","5 inch straight","Fuel / 3800","5.9 compound turbos; 1000 hp"},
    {"2JZ Swap Custom", ARISTO, CarJdm,3, 700,850,1.8,1400,.90, 1.10,1.18,.22,1.3,4500,1,3.769,2.02,0,0,2,1,CarManual,"3.827,2.360,1.685,1.312,1.000,0.793","V160 6MT","E85","265/35R18 street","3.5 inch","Spark / 8000","2JZ-GTE swap; any chassis; editable weight/drive"},
    {"RB26 Swap Custom", R34, CarJdm,3, 700,750,1.8,1400,.96, 1.08,1.18,.22,1.3,4500,1,3.545,2.04,2,0,2,1,CarManual,"3.827,2.360,1.685,1.312,1.000,0.793","Getrag 6MT","E85","265/35R18 street","3.5 inch","Spark / 8000","RB26 swap; any chassis; editable weight/drive"},
    // Built for one job. No boost means the engine keeps its own breathing.
    {"Drift E36 LS1", -109, CarDrift,3, 430,520,0,1280,.72, 1.05,1.10,.18,0,0,0,3.730,1.98,0,0,1,0,CarManual,"2.660,1.780,1.300,1.000,0.740,0.500","T56 6MT","93","235/40R18 drift","3 inch straight","Spark / 7000","LS1 swap; angle kit; hydro handbrake", /*w*/1.03},
    {"Drift Chaser 1JZ", CHASER, CarDrift,3, 520,600,1.5,1480,.74, 1.02,1.15,.19,1.05,4300,1,4.100,2.00,0,0,2,0,CarManual,"3.251,1.955,1.310,1.000,0.753","R154 5MT","E85","255/35R18 drift","3 inch screamer pipe","Spark / 8000","1JZ single turbo; long-door slider", /*w*/1.03},
    {"Drift FD 13B", FD, CarDrift,3, 480,430,1.3,1220,.73, 1.06,1.15,.18,1.0,4500,1,4.300,1.98,0,0,1,0,CarManual,"3.483,2.015,1.391,1.000,0.719","FD 5MT","93","255/35R18 drift","3 inch open","Spark / 8800","Street-port 13B; bangs off the gas", /*w*/0.88},
    {"Drift 370Z", Z370, CarDrift,2, 370,380,0,1430,.72, 1.00,1.08,.18,0,0,0,3.916,2.05,0,0,0,0,CarManual,"3.794,2.324,1.624,1.271,1.000,0.794","CD009 6MT","93","245/40R18 drift","2.5 inch Y-pipe","Fuel / 7700","VQ37; welded diff; cams", /*w*/1.24},
    {"Time Attack Evo X", EVOX, CarTrack,4, 700,720,2.0,1230,1.38, .94,1.15,.07,1.15,4800,1,4.687,2.03,2,0,3,1,CarSequential,"2.615,1.938,1.556,1.286,1.095,0.905","PPG 6SEQ","Race","295/30R18 slick","3.5 inch titanium","Spark / 8600","4B11T; big wing; sequential", /*w*/1.39},
    {"Time Attack S2000", AP1, CarTrack,3, 290,235,0,1050,1.28, .92,1.05,.08,0,0,0,4.770,1.95,0,0,3,1,CarSequential,"2.727,1.956,1.565,1.300,1.120,0.960","6SEQ dog box","Race","255/40R17 slick","70 mm titanium","Spark / 9400","F20C; throttle bodies; no turbo", /*w*/1.27},
    {"Time Attack GT3", GT3RS992, CarTrack,4, 565,485,0,1290,1.48, .90,1.06,.07,0,0,0,3.440,2.08,0,0,3,1,CarSequential,"3.15,2.16,1.65,1.33,1.12,0.96","Porsche 6SEQ","Race","325/30R20 slick","Race headers","Spark / 9300","Cup-style 4.0 flat-six; real aero", /*w*/1.60},
    {"Group B Quattro S1", -9, CarRally,4, 530,590,1.6,1090,1.02, 1.00,1.05,.16,1.25,4500,1,4.300,1.98,2,0,3,1,CarManual,"3.500,2.083,1.368,0.962,0.759","S1 E2 6-speed style 5MT","Race","Gravel","Side exit","Spark / 8400","2.1 five; Umluft air recirculation; 1985", /*w*/1.17},
    {"Rally Delta HF", DELTA, CarRally,3, 380,480,1.5,1120,.98, .92,1.10,.10,.95,4200,1,4.100,1.92,2,0,2,1,CarSequential,"2.750,2.000,1.560,1.250,1.050,0.900","6SEQ dog box","Race","Gravel","2.75 inch open","Spark / 7500","Group A Lampredi; gravel mapping", /*w*/1.03},
    {"Rally 22B Gravel", IMP22B, CarRally,3, 360,500,1.5,1230,.98, 1.05,1.10,.11,.95,4200,1,4.444,1.95,2,0,2,1,CarSequential,"2.785,2.050,1.590,1.270,1.050,0.880","Prodrive 6SEQ","Race","Gravel","3 inch unequal","Spark / 7800","EJ22; anti-lag; blue and gold", /*w*/0.86},
    {"Rally Yaris WRC", -60, CarRally,4, 380,425,1.8,1190,1.08, .90,1.12,.06,.75,4500,1,4.300,1.96,2,1,3,1,CarSequential,"2.750,2.050,1.620,1.310,1.080,0.900","Xtrac 6SEQ","Race","Gravel","Side exit","Fuel / 8300","1.6 three; full anti-lag; 2017 rules", /*w*/1.00},
    {"Drag Supra 1500", ARISTO, CarDrag,4, 1500,1350,3.2,1430,1.55, 1.10,1.35,.10,1.35,5200,1,3.266,2.24,0,0,3,2,CarAuto,"2.48,1.48,1.00","TH400 3AT","Race","315/60R15 slick","4 inch hood exit","Spark / 9000","2JZ; 88 mm turbo; transbrake", /*w*/1.57},
    {"Drag Nova LSX 454", -103, CarDrag,4, 1800,1900,2.8,1420,1.62, 1.10,1.35,.10,1.30,4500,1,3.250,2.34,0,0,3,2,CarAuto,"1.76,1.00","Powerglide 2AT","Race","33 inch slick","5 inch bullhorns","Spark / 7800","LSX twin turbo; two-speed; no prep", /*w*/0.81},
    {"Blown HEMI Pro Mod", -70, CarDrag,4, 2000,2100,2.6,1180,1.80, .80,1.35,.08,0,5000,0,3.500,2.60,0,0,3,2,CarAuto,"2.10,1.45,1.00","Lenco 3-speed","Race","34 inch slick","Zoomies","Spark / 8200","426 architecture; 14-71 blower; zoomies", /*w*/0.97},
    {"Drag Busa Turbo", BUSA, CarDrag,4, 480,340,1.8,360,1.35, 1.05,1.15,.05,.85,6000,0,4.100,2.05,0,0,3,2,CarSequential,"2.615,1.937,1.526,1.285,1.136,1.043","Air shifter 6-speed","Race","Slick; long swingarm","2.5 inch side dump","Spark / 11000","1340 turbo; stretched swingarm", /*w*/1.06},
    {"NA Screamer B16", EK9, CarScreamer,3, 225,175,0,980,.88, .92,1.08,.14,0,0,0,4.785,1.86,1,0,3,1,CarManual,"3.230,2.105,1.458,1.107,0.848","S4C 5MT","Race","205/50R15 semi-slick","60 mm race","Spark / 10000","B16B; 13:1; throttle bodies; big cams", /*w*/1.14},
    {"NA AE86 ITB", AE86, CarScreamer,3, 205,175,0,880,.86, .95,1.10,.15,0,0,0,4.778,1.82,0,0,3,1,CarManual,"2.341,1.607,1.195,1.000,0.886","TRD 5MT close","Race","195/50R15 semi-slick","60 mm race","Spark / 10200","4A-GE 7AG; trumpets; N2 cams", /*w*/1.33},
    {"NA E46 CSL Race", E46, CarScreamer,3, 420,380,0,1200,1.10, .95,1.06,.08,0,0,0,4.100,2.05,0,0,3,1,CarSequential,"2.750,1.950,1.520,1.250,1.070,0.930","6SEQ dog box","Race","265/35R18 slick","Race 76 mm twin","Spark / 9000","S54; carbon airbox; ten-tenths intake howl", /*w*/1.42},
    {"NA Peripheral 13B", RX8, CarScreamer,3, 320,235,0,1080,.98, .98,1.15,.14,0,0,0,4.777,1.96,0,0,3,1,CarManual,"3.483,2.015,1.391,1.000,0.806","RX 5MT close","Race","255/40R17 slick","3 inch open","Spark / 10500","Peripheral ports; brap at idle", /*w*/1.25},
    {"Swap Miata LS1", -109, CarSwap,3, 400,500,0,1130,.86, 1.02,1.08,.21,0,0,0,3.730,1.90,0,0,1,1,CarManual,"2.660,1.780,1.300,1.000,0.740,0.500","T56 6MT","93","245/40R17 street","2.5 inch duals","Spark / 6800","5.7 V8 in a one-tonne roadster", /*w*/0.96},
    {"Swap Kei Truck Busa", BUSA, CarSwap,2, 190,150,0,760,.72, 1.10,1.05,.06,0,0,0,7.300,1.72,0,0,0,0,CarSequential,"2.615,1.937,1.526,1.285,1.136,1.043","Hayabusa 6-speed","93","165/50R14","Bike can, one side","Spark / 10800","A bike engine under the bench seat", /*w*/1.47},
    {"Swap Mini Type R", FL5, CarSwap,3, 360,450,1.8,820,.78, .88,1.08,.18,.80,4000,0,3.842,1.75,1,0,2,1,CarManual,"3.625,2.115,1.529,1.125,0.911,0.734","FL5 6MT","E85","195/50R13 semi-slick","2.5 inch","Spark / 7400","Turbo K-series in a 1970 Mini", /*w*/0.83},
    {"Swap Wagon LFA V10", LFA, CarSwap,4, 560,485,0,1520,.96, 1.05,1.00,.09,0,0,0,4.302,2.10,0,0,2,1,CarSequential,"3.231,2.188,1.609,1.233,0.970,0.795","ASG 6SEQ","93","275/35R19 street","Titanium, no silencer","Spark / 9300","4.8 V10 in a brown estate car", /*w*/1.27},
    {"Swap Beetle EJ22", IMP22B, CarSwap,3, 330,420,1.3,870,.84, .90,1.05,.20,.90,3800,0,3.700,1.95,0,0,2,1,CarManual,"3.083,2.062,1.545,1.151,0.825","22B 5MT","E85","205/60R15 street","2.5 inch unequal","Spark / 7500","Right idea, wrong decade: flat-four turbo", /*w*/0.86},
};
static constexpr int tunedCarCount = sizeof(tunedCars) / sizeof(tunedCars[0]);
