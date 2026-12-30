using CityDriver.Sim.Tests;

if (args is ["--time-sound"]) { EngineSoundTests.Time(); return 0; }
if (args is ["--sound", ..]) { EngineSoundTests.Run(args.ElementAtOrDefault(1)); return Check.Finish(); }

ComponentTests.Run();
BehaviourTests.Run();
Traces.Run();
EngineSoundTests.Run();
return Check.Finish();
