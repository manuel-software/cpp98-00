#include <iostream>

int	main(int argc, char *argv[])
{
	if (argc == 1)
		std::cout << "* LOUD AND UNBEARABLE FEEDBACK NOISE *";
	else
		while (*(++argv)) {
			std::string str(*argv);
			for (size_t i = 0; i < str.length(); i++)
				std::cout << (char)std::toupper(str.at(i));
		}
	std::cout << std::endl;
	return (0);
}
