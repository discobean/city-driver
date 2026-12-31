using CityDriver.Sim.Tests;

if (args is ["--revforge"]) { RevforgeTests.Run(); return Check.Finish(); }
if (args is ["--crash"]) { CrashTests.Run(); return Check.Finish(); }
if (args is ["--ground"]) { GroundTests.Run(); return Check.Finish(); }
if (args is ["--track"]) { TrackTests.Run(); return Check.Finish(); }
if (args is ["--ours"]) { ComponentTests.Run(); BehaviourTests.Run(); Traces.Run(); return Check.Finish(); }

ComponentTests.Run();
BehaviourTests.Run();
Traces.Run();
RevforgeTests.Run();
GroundTests.Run();
TrackTests.Run();
CrashTests.Run();
return Check.Finish();
